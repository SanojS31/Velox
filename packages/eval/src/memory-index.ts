import {
  bm25DocumentVector,
  bm25Idf,
  chunkEmbeddingText,
  type RetrieverDeps,
  type SparseVector,
} from "@docmind/ai-rag";
import type { ChunkDraft } from "@docmind/shared";

interface StoredChunk {
  draft: ChunkDraft;
  vector: number[];
  sparse: Map<number, number>;
}

function dot(a: readonly number[], b: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] as number) * (b[i] as number);
  return sum;
}

function norm(v: readonly number[]): number {
  return Math.sqrt(dot(v, v));
}

/** Cosine similarity, as Qdrant computes it for a cosine collection. */
export function cosine(a: readonly number[], b: readonly number[]): number {
  const denominator = norm(a) * norm(b);
  return denominator === 0 ? 0 : dot(a, b) / denominator;
}

/**
 * Stands in for Qdrant and MongoDB during the evaluation, so it needs no running services. It
 * searches every chunk of a document exactly; with a few dozen chunks per document, Qdrant's
 * approximate index returns the same results. Keyword search scores BM25 with term frequencies
 * counted over every chunk in the index, as Qdrant's `idf` modifier counts over the collection.
 */
export function createMemoryIndex() {
  const documents = new Map<string, StoredChunk[]>();
  const VERSION = 1;

  return {
    add(documentId: string, drafts: readonly ChunkDraft[], vectors: readonly number[][]): void {
      if (drafts.length !== vectors.length) {
        throw new Error(`Got ${vectors.length} vectors for ${drafts.length} chunks`);
      }
      documents.set(
        documentId,
        drafts.map((draft, i) => {
          const sparse = bm25DocumentVector(chunkEmbeddingText(draft));
          return {
            draft,
            vector: vectors[i] as number[],
            sparse: new Map(sparse.indices.map((id, n) => [id, sparse.values[n] as number])),
          };
        }),
      );
    },

    chunkCount(documentId: string): number {
      return documents.get(documentId)?.length ?? 0;
    },

    /**
     * The storage half of a retriever. The user id is ignored: the evaluation has one user. With
     * `hybrid`, keyword search is included, so the retriever fuses both rankings.
     */
    retrieverDeps(hybrid = false): Omit<RetrieverDeps, "embedder"> {
      const deps: Omit<RetrieverDeps, "embedder"> = {
        async search(vector, { documentId, topK }) {
          const chunks = documents.get(documentId) ?? [];
          return chunks
            .map((c) => ({
              id: `${documentId}:${c.draft.chunkIndex}`,
              score: cosine(vector, c.vector),
              payload: { chunkIndex: c.draft.chunkIndex },
            }))
            .sort((a, b) => b.score - a.score || a.payload.chunkIndex - b.payload.chunkIndex)
            .slice(0, topK);
        },
        async searchSparse(query: SparseVector, { documentId, topK }) {
          const all = [...documents.values()].flat();
          const idf = new Map(
            query.indices.map((id) => [
              id,
              bm25Idf(all.filter((c) => c.sparse.has(id)).length, all.length),
            ]),
          );
          return (documents.get(documentId) ?? [])
            .map((c) => ({
              id: `${documentId}:${c.draft.chunkIndex}`,
              score: query.indices.reduce(
                (sum, id, n) =>
                  sum + (query.values[n] as number) * (idf.get(id) ?? 0) * (c.sparse.get(id) ?? 0),
                0,
              ),
              payload: { chunkIndex: c.draft.chunkIndex },
            }))
            .filter((r) => r.score > 0)
            .sort((a, b) => b.score - a.score || a.payload.chunkIndex - b.payload.chunkIndex)
            .slice(0, topK);
        },
        async getActiveVersion(documentId) {
          return documents.has(documentId) ? VERSION : null;
        },
        async getChunks(documentId, _version, chunkIndexes) {
          const wanted = new Set(chunkIndexes);
          return (documents.get(documentId) ?? [])
            .filter((c) => wanted.has(c.draft.chunkIndex))
            .map((c) => ({
              _id: `${documentId}:${c.draft.chunkIndex}`,
              chunkIndex: c.draft.chunkIndex,
              text: c.draft.text,
              sectionTitle: c.draft.sectionTitle,
              pageStart: c.draft.pageStart,
              pageEnd: c.draft.pageEnd,
              pageSpans: c.draft.pageSpans,
            }));
        },
      };
      if (!hybrid) delete deps.searchSparse;
      return deps;
    },
  };
}
