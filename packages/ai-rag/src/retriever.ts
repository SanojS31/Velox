import type { PageSpan } from "@docmind/shared";
import type { EmbeddingProvider } from "./embeddings.js";
import { bm25QueryVector, reciprocalRankFusion, type SparseVector } from "./sparse.js";

export interface RetrievedChunk {
  chunkId: string;
  chunkIndex: number;
  text: string;
  sectionTitle?: string;
  pageStart: number;
  pageEnd: number;
  /** Missing for formats without pages and for chunks indexed before spans were stored. */
  pageSpans?: PageSpan[];
  score: number;
}

export interface RetrieverOptions {
  topK?: number;
}

export interface Retriever {
  retrieve(
    query: string,
    userId: string,
    documentId: string,
    options?: RetrieverOptions,
  ): Promise<RetrievedChunk[]>;
}

export interface SearchResult {
  id: string;
  score: number;
  payload: Record<string, unknown>;
}

export interface SearchScope {
  userId: string;
  documentId: string;
  ingestionVersion: number;
  topK: number;
}

export interface RetrieverDeps {
  embedder: EmbeddingProvider;
  search(vector: number[], opts: SearchScope): Promise<SearchResult[]>;
  /**
   * Keyword (BM25) search. When it is given, retrieval is hybrid: both searches run and their
   * rankings are merged with reciprocal rank fusion.
   */
  searchSparse?(vector: SparseVector, opts: SearchScope): Promise<SearchResult[]>;
  getActiveVersion(documentId: string): Promise<number | null>;
  getChunks(
    documentId: string,
    ingestionVersion: number,
    chunkIndexes: number[],
  ): Promise<
    {
      _id: string;
      chunkIndex: number;
      text: string;
      sectionTitle?: string | null;
      pageStart?: number | null;
      pageEnd?: number | null;
      pageSpans?: PageSpan[] | null;
    }[]
  >;
}

/** Each search in hybrid mode returns this many times topK candidates for the fusion. */
export const HYBRID_CANDIDATE_FACTOR = 4;

export function createRetriever(deps: RetrieverDeps): Retriever {
  const { embedder, search, searchSparse, getActiveVersion, getChunks } = deps;

  async function rank(query: string, queryVector: number[], scope: SearchScope) {
    if (!searchSparse) return search(queryVector, scope);
    const candidates = { ...scope, topK: Math.max(20, scope.topK * HYBRID_CANDIDATE_FACTOR) };
    const [dense, sparse] = await Promise.all([
      search(queryVector, candidates),
      searchSparse(bm25QueryVector(query), candidates),
    ]);
    return reciprocalRankFusion([dense, sparse])
      .slice(0, scope.topK)
      .map(({ item, score }) => ({ ...item, score }));
  }

  return {
    async retrieve(query, userId, documentId, options) {
      const queryVector = await embedder.embedQuery(query);

      const activeVersion = await getActiveVersion(documentId);
      if (activeVersion === null) return [];

      const results = await rank(query, queryVector, {
        userId,
        documentId,
        ingestionVersion: activeVersion,
        topK: options?.topK ?? 5,
      });
      if (results.length === 0) return [];

      const chunkIndexes = results.map((r) => r.payload.chunkIndex as number);
      const chunks = await getChunks(documentId, activeVersion, chunkIndexes);

      const chunkMap = new Map(chunks.map((c) => [c.chunkIndex, c]));

      const retrieved: RetrievedChunk[] = [];
      for (const result of results) {
        const idx = result.payload.chunkIndex as number;
        const chunk = chunkMap.get(idx);
        if (!chunk) continue;
        retrieved.push({
          chunkId: String(chunk._id),
          chunkIndex: chunk.chunkIndex,
          text: chunk.text,
          ...(chunk.sectionTitle ? { sectionTitle: chunk.sectionTitle } : {}),
          pageStart: chunk.pageStart ?? 0,
          pageEnd: chunk.pageEnd ?? 0,
          ...(chunk.pageSpans?.length ? { pageSpans: chunk.pageSpans } : {}),
          score: result.score,
        });
      }

      return retrieved.sort((a, b) => b.score - a.score);
    },
  };
}
