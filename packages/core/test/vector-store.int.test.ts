import { randomUUID } from "node:crypto";
import { QdrantClient } from "@qdrant/js-client-rest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createLegacySearch,
  createVectorStore,
  pointIdFor,
  type SparseVector,
  type VectorPoint,
} from "../src/vector-store.js";

const url = process.env.QDRANT_URL ?? "http://127.0.0.1:6333";
const apiKey = process.env.QDRANT_API_KEY ?? "change-me-qdrant";
const run = randomUUID().slice(0, 8);
const collection = `docmind_vtest_${run}_hybrid`;
const legacyCollection = `docmind_vtest_${run}`;
const client = new QdrantClient({ url, apiKey, checkCompatibility: false });
const store = createVectorStore({ url, apiKey, collection, dimensions: 3 });

const sparse = (...terms: [number, number][]): SparseVector => ({
  indices: terms.map(([i]) => i),
  values: terms.map(([, v]) => v),
});

function point(
  userId: string,
  chunkIndex: number,
  vector: number[],
  terms: SparseVector,
): VectorPoint {
  return {
    id: pointIdFor("doc1", 1, chunkIndex),
    vector,
    sparse: terms,
    payload: {
      userId,
      documentId: "doc1",
      ingestionVersion: 1,
      chunkIndex,
      chunkId: `c${chunkIndex}`,
      pageStart: null,
      pageEnd: null,
      sectionTitle: null,
      tokenCount: 10,
      contentHash: `h${chunkIndex}`,
    },
  };
}

const scope = { userId: "u1", documentId: "doc1", ingestionVersion: 1, topK: 5 };

beforeAll(async () => {
  await store.ensureCollection();
  await store.upsert([
    point("u1", 0, [1, 0, 0], sparse([11, 1], [12, 1])),
    point("u1", 1, [0, 1, 0], sparse([13, 1])),
    // The same terms for another user: they must never be returned to u1.
    point("u2", 2, [1, 0, 0], sparse([13, 1])),
  ]);
});

afterAll(async () => {
  await store.dropCollection().catch(() => undefined);
  await client.deleteCollection(legacyCollection).catch(() => undefined);
});

describe("hybrid collection", () => {
  it("is created with a named dense vector and IDF-weighted sparse vectors", async () => {
    const info = await client.getCollection(collection);
    expect((info.config.params.vectors as Record<string, { size: number }>).dense?.size).toBe(3);
    expect(info.config.params.sparse_vectors?.bm25?.modifier).toBe("idf");
  });

  it("ranks by the dense vector", async () => {
    const hits = await store.search([0.2, 1, 0], scope);
    expect(hits.map((h) => h.payload.chunkIndex)).toEqual([1, 0]);
  });

  it("finds chunks by term, only for their owner", async () => {
    const hits = await store.searchSparse(sparse([13, 1]), scope);
    expect(hits.map((h) => h.payload.chunkIndex)).toEqual([1]);
    expect(await store.searchSparse(sparse([99, 1]), scope)).toEqual([]);
  });

  it("returns nothing for a question without terms", async () => {
    expect(await store.searchSparse(sparse(), scope)).toEqual([]);
  });

  it("counts and deletes as before", async () => {
    expect(await store.countVersion("u1", "doc1", 1)).toBe(2);
    await store.deleteDocument("u2", "doc1");
    expect(await store.countVersion("u2", "doc1", 1)).toBe(0);
    expect(await store.countVersion("u1", "doc1", 1)).toBe(2);
  });

  it("refuses to use a dense-only collection under the hybrid name", async () => {
    const name = `docmind_vtest_${run}_old_hybrid`;
    await client.createCollection(name, { vectors: { size: 3, distance: "Cosine" } });
    try {
      const wrong = createVectorStore({ url, apiKey, collection: name, dimensions: 3 });
      await expect(wrong.ensureCollection()).rejects.toThrow();
    } finally {
      await client.deleteCollection(name);
    }
  });
});

describe("legacy search", () => {
  it("returns nothing while the old collection does not exist", async () => {
    const legacy = createLegacySearch({ url, apiKey, collection: `${legacyCollection}_missing` });
    expect(await legacy.search([1, 0, 0], scope)).toEqual([]);
  });

  it("reads the old dense-only collection, scoped to the user", async () => {
    await client.createCollection(legacyCollection, { vectors: { size: 3, distance: "Cosine" } });
    await client.upsert(legacyCollection, {
      wait: true,
      points: [
        {
          id: pointIdFor("doc1", 1, 0),
          vector: [1, 0, 0],
          payload: { userId: "u1", documentId: "doc1", ingestionVersion: 1, chunkIndex: 0 },
        },
        {
          id: pointIdFor("doc1", 1, 1),
          vector: [1, 0, 0],
          payload: { userId: "u2", documentId: "doc1", ingestionVersion: 1, chunkIndex: 1 },
        },
      ],
    });
    const legacy = createLegacySearch({ url, apiKey, collection: legacyCollection });
    const hits = await legacy.search([1, 0, 0], scope);
    expect(hits.map((h) => h.payload.chunkIndex)).toEqual([0]);
  });
});
