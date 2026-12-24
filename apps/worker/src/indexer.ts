import { UnrecoverableError } from "bullmq";
import {
  bm25DocumentVector,
  chunkEmbeddingText,
  EmbeddingError,
  type EmbeddingProvider,
} from "@docmind/ai-rag";
import {
  Document,
  DocumentChunk,
  IngestionRun,
  pointIdFor,
  type VectorPoint,
  type VectorStore,
} from "@docmind/core";
import { DOCUMENT_STATUS, INGESTION_ERRORS, INGESTION_RUN_STATUS } from "@docmind/shared";
import type { Logger } from "./logger.js";
import type { IngestionResult, JobLike } from "./processor.js";
import { embeddingPercent, setProgress } from "./progress.js";

export interface IndexerDeps {
  embedder: EmbeddingProvider;
  vectors: VectorStore;
  logger: Logger;
  /** Chunks embedded and written per round trip. */
  batchSize?: number;
}

export type IndexResult =
  { status: "indexed"; chunkCount: number } | Extract<IngestionResult, { status: "skipped" }>;

/** The fields of a stored chunk that its index entry needs. */
export interface IndexableChunk {
  _id: unknown;
  chunkIndex: number;
  text: string;
  sectionTitle?: string | null;
  pageStart?: number | null;
  pageEnd?: number | null;
  tokenCount: number;
  contentHash: string;
}

/**
 * The index entries for a batch of chunks: the embedding for vector search and BM25 weights for
 * keyword search, both made from the same text (the chunk with its section path).
 */
export function chunkPoints(
  chunks: readonly IndexableChunk[],
  embeddings: readonly number[][],
  scope: { userId: string; documentId: string; version: number },
): VectorPoint[] {
  const { userId, documentId, version } = scope;
  return chunks.map((c, n) => ({
    id: pointIdFor(documentId, version, c.chunkIndex),
    vector: embeddings[n] as number[],
    sparse: bm25DocumentVector(chunkEmbeddingText(c)),
    payload: {
      userId,
      documentId,
      ingestionVersion: version,
      chunkIndex: c.chunkIndex,
      chunkId: String(c._id),
      pageStart: c.pageStart ?? null,
      pageEnd: c.pageEnd ?? null,
      sectionTitle: c.sectionTitle ?? null,
      tokenCount: c.tokenCount,
      contentHash: c.contentHash,
    },
  }));
}

export function createIndexer({ embedder, vectors, logger, batchSize = 16 }: IndexerDeps) {
  /** Is this attempt still the one that should win? A delete or a newer attempt changes the answer. */
  async function stillWanted(documentId: string, version: number): Promise<boolean> {
    return (
      (await Document.exists({
        _id: documentId,
        ingestionVersion: version,
        status: DOCUMENT_STATUS.PROCESSING,
      })) !== null
    );
  }

  async function discard(userId: string, documentId: string, version: number): Promise<void> {
    await vectors.deleteVersion(userId, documentId, version);
    await DocumentChunk.deleteMany({ documentId, ingestionVersion: version });
  }

  async function markFailed(userId: string, documentId: string, version: number): Promise<void> {
    await discard(userId, documentId, version).catch(() => undefined);
    await Document.updateOne(
      { _id: documentId, ingestionVersion: version, status: DOCUMENT_STATUS.PROCESSING },
      {
        $set: {
          status: DOCUMENT_STATUS.FAILED,
          errorCode: "INGESTION_FAILED",
          errorMessage: INGESTION_ERRORS.INGESTION_FAILED,
          progress: null,
        },
      },
    );
    await IngestionRun.updateOne(
      { documentId, version },
      {
        $set: {
          status: INGESTION_RUN_STATUS.FAILED,
          errorCode: "INGESTION_FAILED",
          errorMessage: INGESTION_ERRORS.INGESTION_FAILED,
          finishedAt: new Date(),
        },
      },
    );
  }

  return async function index(job: JobLike): Promise<IndexResult> {
    const { documentId, userId, ingestionVersion: version } = job.data;
    const log = logger.child({ documentId, version });

    const doc = await Document.findOne({ _id: documentId, userId });
    if (!doc) return { status: "skipped", reason: "document_missing" };
    if (doc.status === DOCUMENT_STATUS.DELETING || doc.status === DOCUMENT_STATUS.DELETED) {
      return { status: "skipped", reason: "document_deleted" };
    }
    if (doc.ingestionVersion !== version) return { status: "skipped", reason: "stale_version" };

    const attempt = job.attemptsMade + 1;
    const maxAttempts = job.opts.attempts ?? 1;
    const started = Date.now();

    try {
      await IngestionRun.updateOne({ documentId, version }, { $set: { stage: "EMBEDDING" } });
      await vectors.ensureCollection();

      const chunks = await DocumentChunk.find({ documentId, ingestionVersion: version })
        .sort({ chunkIndex: 1 })
        .lean();
      if (chunks.length === 0) throw new Error("There are no chunks to index");

      // Start from a clean slate, so points left by an earlier attempt cannot disagree with this one.
      await vectors.deleteVersion(userId, documentId, version);

      for (let i = 0; i < chunks.length; i += batchSize) {
        // A long document can take minutes. Stop spending API quota if it was deleted in the meantime.
        if (!(await stillWanted(documentId, version))) {
          await discard(userId, documentId, version);
          log.warn("document changed during indexing; output discarded");
          return { status: "skipped", reason: "superseded" };
        }
        const batch = chunks.slice(i, i + batchSize);
        const embeddings = await embedder.embedDocuments(batch.map(chunkEmbeddingText));
        await vectors.upsert(chunkPoints(batch, embeddings, { userId, documentId, version }));
        const done = Math.min(i + batchSize, chunks.length);
        await setProgress(documentId, version, "embedding", embeddingPercent(done, chunks.length));
      }

      // Only a version whose every chunk is in the index may become searchable.
      await IngestionRun.updateOne({ documentId, version }, { $set: { stage: "INDEXING" } });
      await setProgress(documentId, version, "indexing");
      const indexed = await vectors.countVersion(userId, documentId, version);
      if (indexed !== chunks.length) {
        throw new Error(`Index check failed: ${indexed} of ${chunks.length} chunks are stored`);
      }

      const activated = await Document.updateOne(
        { _id: documentId, ingestionVersion: version, status: DOCUMENT_STATUS.PROCESSING },
        {
          $set: {
            status: DOCUMENT_STATUS.INDEXED,
            activeIngestionVersion: version,
            chunkCount: chunks.length,
            errorCode: null,
            errorMessage: null,
            progress: null,
          },
        },
      );
      if (activated.matchedCount === 0) {
        await discard(userId, documentId, version);
        log.warn("document changed before activation; output discarded");
        return { status: "skipped", reason: "superseded" };
      }

      await IngestionRun.updateOne(
        { documentId, version },
        {
          $set: {
            status: INGESTION_RUN_STATUS.SUCCEEDED,
            stage: "INDEXED",
            finishedAt: new Date(),
            embeddingModel: embedder.model,
            embeddingDimensions: embedder.dimensions,
          },
        },
      );

      // The new version is live. Removing the old one is housekeeping and must not fail the job.
      try {
        await vectors.deleteOtherVersions(userId, documentId, version);
        await DocumentChunk.deleteMany({ documentId, ingestionVersion: { $ne: version } });
      } catch (err) {
        log.warn({ err }, "could not remove an older version; it will be cleaned up later");
      }

      log.info({ chunkCount: chunks.length, ms: Date.now() - started }, "document indexed");
      return { status: "indexed", chunkCount: chunks.length };
    } catch (err) {
      if (err instanceof EmbeddingError && err.permanent) {
        // A rejected key, model or input. Retrying cannot help, so fail now.
        log.error({ err }, "embedding rejected permanently");
        await markFailed(userId, documentId, version);
        throw new UnrecoverableError(err.message);
      }
      log.error({ err, attempt, maxAttempts }, "indexing attempt failed");
      if (attempt >= maxAttempts) await markFailed(userId, documentId, version);
      throw err;
    }
  };
}
