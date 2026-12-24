import { createHash } from "node:crypto";
import { QdrantClient } from "@qdrant/js-client-rest";

/** What we store next to each vector. The text itself stays in MongoDB, the source of truth. */
export interface ChunkPayload {
  userId: string;
  documentId: string;
  ingestionVersion: number;
  chunkIndex: number;
  /** The MongoDB _id of the chunk, so search results can be turned back into text and citations. */
  chunkId: string;
  pageStart: number | null;
  pageEnd: number | null;
  sectionTitle: string | null;
  tokenCount: number;
  contentHash: string;
}

/** Term weights for keyword search: parallel lists of term ids and weights. */
export interface SparseVector {
  indices: number[];
  values: number[];
}

export interface VectorPoint {
  id: string;
  vector: number[];
  /** BM25 term weights of the chunk, for keyword search. */
  sparse: SparseVector;
  payload: ChunkPayload;
}

export interface SearchResult {
  id: string;
  score: number;
  payload: Record<string, unknown>;
}

export interface SearchOptions {
  userId: string;
  documentId?: string;
  ingestionVersion?: number;
  topK?: number;
}

export interface VectorStoreOptions {
  url: string;
  apiKey: string;
  collection: string;
  dimensions: number;
}

/**
 * Every method takes the user id and puts it in the filter. Code that talks to the vector store cannot
 * reach another user's points, even by mistake.
 */
export interface VectorStore {
  readonly collection: string;
  readonly dimensions: number;
  ensureCollection(): Promise<void>;
  upsert(points: VectorPoint[]): Promise<void>;
  countVersion(userId: string, documentId: string, ingestionVersion: number): Promise<number>;
  deleteVersion(userId: string, documentId: string, ingestionVersion: number): Promise<void>;
  /** Removes every version of a document except the one to keep. */
  deleteOtherVersions(userId: string, documentId: string, keepVersion: number): Promise<void>;
  deleteDocument(userId: string, documentId: string): Promise<void>;
  search(vector: number[], options: SearchOptions): Promise<SearchResult[]>;
  /** Keyword search: Qdrant scores the BM25 weights with each term's IDF over the collection. */
  searchSparse(vector: SparseVector, options: SearchOptions): Promise<SearchResult[]>;
  ping(): Promise<boolean>;
  /** Removes the whole collection. For tests and maintenance only. */
  dropCollection(): Promise<void>;
}

/** The named vectors in a collection: the embedding, and the BM25 keyword weights. */
export const DENSE_VECTOR = "dense";
export const SPARSE_VECTOR = "bm25";

/**
 * The collection name carries the model, size and layout, so changing any of them starts a clean
 * index. Collections from before hybrid search held only an unnamed dense vector and had no
 * `_hybrid` suffix (see legacyCollectionName).
 */
export function vectorCollectionName(prefix: string, model: string, dimensions: number): string {
  return `${legacyCollectionName(prefix, model, dimensions)}_hybrid`;
}

/** The name of the dense-only collection used before hybrid search. */
export function legacyCollectionName(prefix: string, model: string, dimensions: number): string {
  return `${prefix}_${model}_${dimensions}`.replace(/[^a-zA-Z0-9_-]/g, "_");
}

/**
 * Qdrant ids must be UUIDs or integers. This derives a stable UUID from the chunk's identity, so writing
 * the same chunk twice overwrites one point instead of creating a second one.
 */
export function pointIdFor(
  documentId: string,
  ingestionVersion: number,
  chunkIndex: number,
): string {
  const bytes = createHash("sha256")
    .update(`${documentId}:${ingestionVersion}:${chunkIndex}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] as number) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] as number) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const match = (key: string, value: string | number) => ({ key, match: { value } });

/** The owner always, and the document and version when given. */
function scopeFilter(options: SearchOptions) {
  const must = [match("userId", options.userId)];
  if (options.documentId) must.push(match("documentId", options.documentId));
  if (options.ingestionVersion !== undefined) {
    must.push(match("ingestionVersion", options.ingestionVersion));
  }
  return must;
}

function toResult(p: { id: string | number; score: number; payload?: unknown }): SearchResult {
  return {
    id: String(p.id),
    score: p.score,
    payload: (p.payload ?? {}) as Record<string, unknown>,
  };
}

export function createVectorStore(options: VectorStoreOptions): VectorStore {
  const { collection, dimensions } = options;
  const client = new QdrantClient({
    url: options.url,
    apiKey: options.apiKey,
    // The compatibility check makes an extra request on start-up and prints warnings for newer servers.
    checkCompatibility: false,
  });

  const ownedBy = (userId: string, documentId: string) => [
    match("userId", userId),
    match("documentId", documentId),
  ];

  let ready: Promise<void> | null = null;

  async function setUp(): Promise<void> {
    const exists = (await client.collectionExists(collection)).exists;
    if (!exists) {
      try {
        await client.createCollection(collection, {
          vectors: { [DENSE_VECTOR]: { size: dimensions, distance: "Cosine" } },
          // With the idf modifier Qdrant multiplies each term weight by its inverse document
          // frequency at query time, which turns the stored term weights into BM25 scores.
          sparse_vectors: { [SPARSE_VECTOR]: { modifier: "idf" } },
        });
      } catch (err) {
        // Another process may have created it at the same moment.
        if (!(await client.collectionExists(collection)).exists) throw err;
      }
    }

    const info = await client.getCollection(collection);
    const vectors = info.config.params.vectors as Record<string, { size?: number }> | undefined;
    const size = vectors?.[DENSE_VECTOR]?.size;
    if (size !== dimensions) {
      throw new Error(
        `Collection ${collection} holds ${size ?? "unknown"}-dimension "${DENSE_VECTOR}" vectors but ${dimensions} are configured`,
      );
    }
    if (!info.config.params.sparse_vectors?.[SPARSE_VECTOR]) {
      throw new Error(`Collection ${collection} has no "${SPARSE_VECTOR}" sparse vectors`);
    }

    // Filtering on these fields is on every query, so they get an index. Creating one again is harmless.
    await client.createPayloadIndex(collection, {
      field_name: "userId",
      field_schema: "keyword",
      wait: true,
    });
    await client.createPayloadIndex(collection, {
      field_name: "documentId",
      field_schema: "keyword",
      wait: true,
    });
    await client.createPayloadIndex(collection, {
      field_name: "ingestionVersion",
      field_schema: "integer",
      wait: true,
    });
  }

  return {
    collection,
    dimensions,

    ensureCollection() {
      ready ??= setUp().catch((err: unknown) => {
        ready = null; // allow a retry after a failure
        throw err;
      });
      return ready;
    },

    async upsert(points) {
      if (points.length === 0) return;
      await client.upsert(collection, {
        wait: true,
        points: points.map((p) => ({
          id: p.id,
          vector: { [DENSE_VECTOR]: p.vector, [SPARSE_VECTOR]: p.sparse },
          payload: { ...p.payload },
        })),
      });
    },

    async countVersion(userId, documentId, ingestionVersion) {
      const result = await client.count(collection, {
        exact: true,
        filter: {
          must: [...ownedBy(userId, documentId), match("ingestionVersion", ingestionVersion)],
        },
      });
      return result.count;
    },

    async deleteVersion(userId, documentId, ingestionVersion) {
      await client.delete(collection, {
        wait: true,
        filter: {
          must: [...ownedBy(userId, documentId), match("ingestionVersion", ingestionVersion)],
        },
      });
    },

    async deleteOtherVersions(userId, documentId, keepVersion) {
      await client.delete(collection, {
        wait: true,
        filter: {
          must: ownedBy(userId, documentId),
          must_not: [match("ingestionVersion", keepVersion)],
        },
      });
    },

    async deleteDocument(userId, documentId) {
      await client.delete(collection, {
        wait: true,
        filter: { must: ownedBy(userId, documentId) },
      });
    },

    async search(vector, options) {
      const { points } = await client.query(collection, {
        query: vector,
        using: DENSE_VECTOR,
        limit: options.topK ?? 5,
        with_payload: true,
        filter: { must: scopeFilter(options) },
        score_threshold: 0.0,
      });
      return points.map(toResult);
    },

    async searchSparse(vector, options) {
      // A question made only of stop words has no terms, and Qdrant rejects an empty query.
      if (vector.indices.length === 0) return [];
      const { points } = await client.query(collection, {
        query: { indices: vector.indices, values: vector.values },
        using: SPARSE_VECTOR,
        limit: options.topK ?? 5,
        with_payload: true,
        filter: { must: scopeFilter(options) },
      });
      return points.map(toResult);
    },

    async ping() {
      try {
        await client.getCollections();
        return true;
      } catch {
        return false;
      }
    },

    async dropCollection() {
      ready = null;
      await client.deleteCollection(collection);
    },
  };
}

export interface LegacySearch {
  readonly collection: string;
  /** Dense search in the old collection. Returns nothing once that collection is gone. */
  search(vector: number[], options: SearchOptions): Promise<SearchResult[]>;
}

/**
 * Reads the dense-only collection from before hybrid search, so documents keep answering while
 * the new collection is filled. Used only when the new collection has nothing for a document.
 */
export function createLegacySearch(options: Omit<VectorStoreOptions, "dimensions">): LegacySearch {
  const { collection } = options;
  const client = new QdrantClient({
    url: options.url,
    apiKey: options.apiKey,
    checkCompatibility: false,
  });
  let exists: Promise<boolean> | null = null;
  return {
    collection,
    async search(vector, opts) {
      exists ??= client
        .collectionExists(collection)
        .then((r) => r.exists)
        .catch(() => {
          exists = null; // try again next time
          return false;
        });
      if (!(await exists)) return [];
      try {
        const { points } = await client.query(collection, {
          query: vector,
          limit: opts.topK ?? 5,
          with_payload: true,
          filter: { must: scopeFilter(opts) },
          score_threshold: 0.0,
        });
        return points.map(toResult);
      } catch {
        exists = null; // it may have just been dropped
        return [];
      }
    },
  };
}
