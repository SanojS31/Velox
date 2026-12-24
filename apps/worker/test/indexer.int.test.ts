import { createHash } from "node:crypto";
import { UnrecoverableError } from "bullmq";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bm25QueryVector, EmbeddingError, type EmbeddingProvider } from "@docmind/ai-rag";
import { Document, DocumentChunk, IngestionRun, newObjectId } from "@docmind/core";
import { DOCUMENT_STATUS, INGESTION_RUN_STATUS } from "@docmind/shared";
import { createBackfill } from "../src/backfill.js";
import { createCleaner } from "../src/cleaner.js";
import { createIndexer } from "../src/indexer.js";
import { createProcessor } from "../src/processor.js";
import { createIngestionWorker } from "../src/worker.js";
import type { CleanupJobData } from "@docmind/shared";
import {
  fakeJob,
  ingestionJobId,
  seedDocument,
  startWorkerTestInfra,
  waitFor,
  type Seeded,
  type WorkerTestInfra,
} from "./helpers.js";

let infra: WorkerTestInfra;
let dims: number;

// About six chunks at the default size, so batching and several round trips are exercised.
const longText = Buffer.from(
  Array.from(
    { length: 400 },
    (_, i) => `Sentence ${i + 1} gives one more detail about the topic.`,
  ).join(" "),
);

/** A repeatable pseudo-random unit vector for a text, so tests need no real embedding service. */
function vectorFor(text: string, dimensions: number): number[] {
  let seed = createHash("sha256").update(text).digest().readUInt32LE(0);
  const values = Array.from({ length: dimensions }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32 - 0.5;
  });
  const norm = Math.hypot(...values);
  return values.map((v) => v / norm);
}

interface FakeEmbedderOptions {
  /** Runs inside every embedding call, with the number of the call, to simulate things happening meanwhile. */
  onCall?: (call: number) => Promise<void>;
  failWith?: Error;
}

function makeEmbedder(options: FakeEmbedderOptions = {}) {
  const calls: string[][] = [];
  const embedder: EmbeddingProvider = {
    model: "fake-embed",
    dimensions: dims,
    async embedDocuments(texts) {
      calls.push(texts);
      await options.onCall?.(calls.length);
      if (options.failWith) throw options.failWith;
      return texts.map((t) => vectorFor(t, dims));
    },
    async embedQuery(text) {
      return vectorFor(text, dims);
    },
  };
  return { embedder, calls };
}

function indexerWith(embedder: EmbeddingProvider, batchSize = 16, vectors = infra.vectors) {
  return createIndexer({ embedder, vectors, logger: infra.logger, batchSize });
}

let processor: ReturnType<typeof createProcessor>;

/** Seeds a document and runs the chunking stage, the way the worker does before indexing. */
async function chunked(version = 1): Promise<Seeded> {
  const seeded = await seedDocument(infra, { sourceType: "txt", bytes: longText, version });
  expect((await processor(fakeJob(seeded.data))).status).toBe("chunked");
  return seeded;
}

const chunkCountOf = (s: Seeded, version = 1) =>
  DocumentChunk.countDocuments({ documentId: s.documentId, ingestionVersion: version });

beforeAll(async () => {
  infra = await startWorkerTestInfra();
  dims = infra.config.embedding.dimensions;
  processor = createProcessor({
    storage: infra.storage,
    logger: infra.logger,
    limits: infra.config.limits,
    chunk: infra.config.chunk,
  });
});

afterAll(async () => {
  await infra.close();
});

describe("indexer: success", () => {
  it("stores every chunk in the index and makes the version searchable", async () => {
    const seeded = await chunked();
    const { embedder } = makeEmbedder();
    const result = await indexerWith(embedder)(fakeJob(seeded.data));

    const chunkCount = await chunkCountOf(seeded);
    expect(chunkCount).toBeGreaterThan(2);
    expect(result).toEqual({ status: "indexed", chunkCount });
    expect(await infra.vectors.countVersion(seeded.userId, seeded.documentId, 1)).toBe(chunkCount);

    const doc = await Document.findById(seeded.documentId);
    const run = await IngestionRun.findOne({ documentId: seeded.documentId, version: 1 });
    expect(doc?.status).toBe(DOCUMENT_STATUS.INDEXED);
    expect(doc?.activeIngestionVersion).toBe(1);
    expect(run?.status).toBe(INGESTION_RUN_STATUS.SUCCEEDED);
    expect(run?.stage).toBe("INDEXED");
    expect(run?.embeddingModel).toBe("fake-embed");
    expect(run?.embeddingDimensions).toBe(dims);
    expect(run?.finishedAt).toBeTruthy();
  });

  it("reports rising embedding progress, then clears it and records the chunk count", async () => {
    const seeded = await chunked();
    const seen: { stage: string; percent: number }[] = [];
    const { embedder } = makeEmbedder({
      onCall: async () => {
        const doc = await Document.findById(seeded.documentId).lean();
        if (doc?.progress) seen.push({ stage: doc.progress.stage, percent: doc.progress.percent });
      },
    });
    await indexerWith(embedder, 2)(fakeJob(seeded.data));

    expect(seen.length).toBeGreaterThan(2);
    expect(seen.every((p) => p.stage === "embedding")).toBe(true);
    expect(seen[0]?.percent).toBe(25);
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]!.percent).toBeGreaterThan(seen[i - 1]!.percent);
    }
    expect(seen.at(-1)!.percent).toBeLessThan(95);

    const doc = await Document.findById(seeded.documentId);
    expect(doc?.progress).toBeNull();
    expect(doc?.chunkCount).toBe(await chunkCountOf(seeded));
  });

  it("does not let a stale attempt overwrite the progress of the current one", async () => {
    const seeded = await chunked();
    // A retry starts version 2 while version 1 is in the middle of embedding.
    const { embedder } = makeEmbedder({
      onCall: async (call) => {
        if (call !== 1) return;
        await Document.updateOne(
          { _id: seeded.documentId },
          { $set: { ingestionVersion: 2, progress: { stage: "parsing", percent: 5 } } },
        );
      },
    });
    const result = await indexerWith(embedder, 2)(fakeJob(seeded.data));

    expect(result).toEqual({ status: "skipped", reason: "superseded" });
    const doc = await Document.findById(seeded.documentId).lean();
    expect(doc?.progress).toEqual({ stage: "parsing", percent: 5 });
  });

  it("only ever finds points for the user they belong to", async () => {
    const seeded = await chunked();
    await indexerWith(makeEmbedder().embedder)(fakeJob(seeded.data));

    expect(await infra.vectors.countVersion(newObjectId(), seeded.documentId, 1)).toBe(0);
  });

  it("embeds in batches of the configured size", async () => {
    const seeded = await chunked();
    const { embedder, calls } = makeEmbedder();
    await indexerWith(embedder, 2)(fakeJob(seeded.data));

    const chunkCount = await chunkCountOf(seeded);
    expect(calls).toHaveLength(Math.ceil(chunkCount / 2));
    expect(calls.every((batch) => batch.length <= 2)).toBe(true);
  });

  it("gives the same result when the job runs again", async () => {
    const seeded = await chunked();
    const index = indexerWith(makeEmbedder().embedder);
    await index(fakeJob(seeded.data));
    await index(fakeJob(seeded.data, 1));

    expect(await infra.vectors.countVersion(seeded.userId, seeded.documentId, 1)).toBe(
      await chunkCountOf(seeded),
    );
  });

  it("replaces the earlier version once the new one is fully indexed", async () => {
    const seeded = await chunked();
    const index = indexerWith(makeEmbedder().embedder);
    await index(fakeJob(seeded.data));

    await Document.updateOne({ _id: seeded.documentId }, { $set: { ingestionVersion: 2 } });
    await IngestionRun.create({ documentId: seeded.documentId, userId: seeded.userId, version: 2 });
    const second = { ...seeded.data, ingestionVersion: 2 };
    expect((await processor(fakeJob(second))).status).toBe("chunked");
    expect((await index(fakeJob(second))).status).toBe("indexed");

    const doc = await Document.findById(seeded.documentId);
    expect(doc?.activeIngestionVersion).toBe(2);
    expect(await infra.vectors.countVersion(seeded.userId, seeded.documentId, 1)).toBe(0);
    expect(await infra.vectors.countVersion(seeded.userId, seeded.documentId, 2)).toBe(
      await chunkCountOf(seeded, 2),
    );
    expect(await chunkCountOf(seeded, 1)).toBe(0);
  });
});

describe("indexer: skipped jobs", () => {
  it("skips a document that does not exist", async () => {
    const result = await indexerWith(makeEmbedder().embedder)(
      fakeJob({ documentId: newObjectId(), userId: newObjectId(), ingestionVersion: 1 }),
    );
    expect(result).toEqual({ status: "skipped", reason: "document_missing" });
  });

  it("skips a document that is being deleted", async () => {
    const seeded = await chunked();
    await Document.updateOne(
      { _id: seeded.documentId },
      { $set: { status: DOCUMENT_STATUS.DELETING } },
    );
    const { embedder, calls } = makeEmbedder();
    const result = await indexerWith(embedder)(fakeJob(seeded.data));

    expect(result).toEqual({ status: "skipped", reason: "document_deleted" });
    expect(calls).toHaveLength(0); // no API quota was spent
  });

  it("skips a job for an older version", async () => {
    const seeded = await chunked();
    await Document.updateOne({ _id: seeded.documentId }, { $set: { ingestionVersion: 2 } });
    const result = await indexerWith(makeEmbedder().embedder)(fakeJob(seeded.data));
    expect(result).toEqual({ status: "skipped", reason: "stale_version" });
  });

  it("discards what it wrote when the document is deleted while it works", async () => {
    const seeded = await chunked();
    const { embedder, calls } = makeEmbedder({
      // The delete request arrives while the first batch is being embedded.
      onCall: async (call) => {
        if (call === 1) {
          await Document.updateOne(
            { _id: seeded.documentId },
            { $set: { status: DOCUMENT_STATUS.DELETING } },
          );
        }
      },
    });
    const result = await indexerWith(embedder, 2)(fakeJob(seeded.data));

    expect(result).toEqual({ status: "skipped", reason: "superseded" });
    expect(calls).toHaveLength(1); // it stopped instead of embedding the rest
    expect(await infra.vectors.countVersion(seeded.userId, seeded.documentId, 1)).toBe(0);
    expect(await chunkCountOf(seeded)).toBe(0);
  });
});

describe("indexer: failures", () => {
  it("leaves the document processing after a temporary failure that will be retried", async () => {
    const seeded = await chunked();
    const { embedder } = makeEmbedder({ failWith: new Error("temporary outage") });
    await expect(indexerWith(embedder)(fakeJob(seeded.data, 0, 5))).rejects.toThrow(
      "temporary outage",
    );

    const doc = await Document.findById(seeded.documentId);
    expect(doc?.status).toBe(DOCUMENT_STATUS.PROCESSING);
    expect(doc?.activeIngestionVersion).toBe(0);
  });

  it("marks the document failed and removes its data when the last attempt fails", async () => {
    const seeded = await chunked();
    const { embedder } = makeEmbedder({ failWith: new Error("temporary outage") });
    await expect(indexerWith(embedder)(fakeJob(seeded.data, 4, 5))).rejects.toThrow();

    const doc = await Document.findById(seeded.documentId);
    const run = await IngestionRun.findOne({ documentId: seeded.documentId, version: 1 });
    expect(doc?.status).toBe(DOCUMENT_STATUS.FAILED);
    expect(doc?.errorCode).toBe("INGESTION_FAILED");
    expect(run?.status).toBe(INGESTION_RUN_STATUS.FAILED);
    expect(await infra.vectors.countVersion(seeded.userId, seeded.documentId, 1)).toBe(0);
    expect(await chunkCountOf(seeded)).toBe(0);
  });

  it("fails permanently, without retries, when the embedding service rejects the request", async () => {
    const seeded = await chunked();
    const { embedder } = makeEmbedder({ failWith: new EmbeddingError("API key not valid", true) });
    await expect(indexerWith(embedder)(fakeJob(seeded.data, 0, 5))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );

    const doc = await Document.findById(seeded.documentId);
    expect(doc?.status).toBe(DOCUMENT_STATUS.FAILED);
    expect(doc?.errorCode).toBe("INGESTION_FAILED");
  });

  it("does not activate a version when the index is missing chunks", async () => {
    const seeded = await chunked();
    // A store that silently loses one point of every batch.
    const lossy = {
      ...infra.vectors,
      upsert: (points: Parameters<typeof infra.vectors.upsert>[0]) =>
        infra.vectors.upsert(points.slice(1)),
    };
    await expect(
      indexerWith(makeEmbedder().embedder, 16, lossy)(fakeJob(seeded.data)),
    ).rejects.toThrow(/Index check failed/);

    const doc = await Document.findById(seeded.documentId);
    expect(doc?.status).not.toBe(DOCUMENT_STATUS.INDEXED);
    expect(doc?.activeIngestionVersion).toBe(0);
  });
});

describe("worker with indexing", () => {
  it("takes a queued document all the way to INDEXED", async () => {
    const worker = createIngestionWorker({
      config: infra.config,
      storage: infra.storage,
      logger: infra.logger,
      embedder: makeEmbedder().embedder,
      vectors: infra.vectors,
    });
    try {
      const seeded = await seedDocument(infra, { sourceType: "txt", bytes: longText });
      await infra.queue.add("ingest", seeded.data, {
        jobId: ingestionJobId(seeded.documentId, 1),
      });

      await waitFor(
        async () =>
          (await Document.findById(seeded.documentId))?.status === DOCUMENT_STATUS.INDEXED,
      );
      expect(await infra.vectors.countVersion(seeded.userId, seeded.documentId, 1)).toBe(
        await chunkCountOf(seeded),
      );
    } finally {
      await worker.close();
    }
  });
});

describe("cleaner", () => {
  it("removes vectors, chunks, runs and the document record", async () => {
    const seeded = await chunked();
    const { embedder } = makeEmbedder();
    await indexerWith(embedder)(fakeJob(seeded.data));
    expect(await infra.vectors.countVersion(seeded.userId, seeded.documentId, 1)).toBeGreaterThan(
      0,
    );

    const doc = await Document.findById(seeded.documentId);
    const cleaner = createCleaner({
      vectors: infra.vectors,
      storage: infra.storage,
      logger: infra.logger,
    });
    const jobData: CleanupJobData = {
      documentId: seeded.documentId,
      userId: seeded.userId,
      storageKey: doc!.storageKey,
    };
    const result = await cleaner({ data: jobData });
    expect(result).toEqual({ status: "cleaned" });

    expect(await Document.findById(seeded.documentId)).toBeNull();
    expect(await DocumentChunk.countDocuments({ documentId: seeded.documentId })).toBe(0);
    expect(await IngestionRun.countDocuments({ documentId: seeded.documentId })).toBe(0);
    expect(await infra.vectors.countVersion(seeded.userId, seeded.documentId, 1)).toBe(0);
  });
});

describe("hybrid index", () => {
  it("stores keyword weights, so a chunk can be found by its words", async () => {
    const seeded = await chunked();
    await indexerWith(makeEmbedder().embedder)(fakeJob(seeded.data));

    const hits = await infra.vectors.searchSparse(bm25QueryVector("Sentence 250 detail"), {
      userId: seeded.userId,
      documentId: seeded.documentId,
      ingestionVersion: 1,
      topK: 3,
    });
    expect(hits.length).toBeGreaterThan(0);
    const top = await DocumentChunk.findById(hits[0]!.payload.chunkId);
    expect(top?.text).toContain("Sentence 250 ");
  });
});

describe("backfill", () => {
  it("adds indexed documents that are missing from the collection, without touching their version", async () => {
    const seeded = await chunked();
    await indexerWith(makeEmbedder().embedder)(fakeJob(seeded.data));
    const chunkCount = await chunkCountOf(seeded);
    // As if the document had been indexed into the old collection only.
    await infra.vectors.deleteDocument(seeded.userId, seeded.documentId);
    expect(await infra.vectors.countVersion(seeded.userId, seeded.documentId, 1)).toBe(0);

    const { embedder, calls } = makeEmbedder();
    const backfill = createBackfill({ vectors: infra.vectors, embedder, logger: infra.logger });
    const first = await backfill();
    expect(first.failed).toBe(0);
    expect(first.indexed).toBeGreaterThanOrEqual(1);
    expect(await infra.vectors.countVersion(seeded.userId, seeded.documentId, 1)).toBe(chunkCount);

    const doc = await Document.findById(seeded.documentId);
    expect(doc?.status).toBe(DOCUMENT_STATUS.INDEXED);
    expect(doc?.ingestionVersion).toBe(1);
    expect(doc?.activeIngestionVersion).toBe(1);

    // A second run finds nothing to do and makes no embedding calls.
    const before = calls.length;
    expect((await backfill()).indexed).toBe(0);
    expect(calls.length).toBe(before);
  });

  it("leaves documents that are not indexed alone", async () => {
    const seeded = await chunked();
    await createBackfill({
      vectors: infra.vectors,
      embedder: makeEmbedder().embedder,
      logger: infra.logger,
    })();
    expect(await infra.vectors.countVersion(seeded.userId, seeded.documentId, 1)).toBe(0);
  });
});
