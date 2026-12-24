import { describe, expect, it, vi } from "vitest";
import type { EmbeddingProvider } from "../src/embeddings.js";
import { createRetriever, type RetrieverDeps } from "../src/retriever.js";

const fakeVector = [0.1, 0.2, 0.3];

function fakeEmbedder(): EmbeddingProvider {
  return {
    model: "test",
    dimensions: 3,
    async embedDocuments(texts) {
      return texts.map(() => fakeVector);
    },
    async embedQuery() {
      return fakeVector;
    },
  };
}

function makeDeps(overrides: Partial<RetrieverDeps> = {}): RetrieverDeps {
  return {
    embedder: fakeEmbedder(),
    search: vi.fn().mockResolvedValue([
      { id: "a", score: 0.9, payload: { chunkIndex: 0, documentId: "doc1" } },
      { id: "b", score: 0.7, payload: { chunkIndex: 1, documentId: "doc1" } },
      { id: "c", score: 0.5, payload: { chunkIndex: 2, documentId: "doc1" } },
    ]),
    getActiveVersion: vi.fn().mockResolvedValue(1),
    getChunks: vi.fn().mockResolvedValue([
      {
        _id: "c0",
        chunkIndex: 0,
        text: "chunk zero",
        sectionTitle: "Intro",
        pageStart: 1,
        pageEnd: 1,
      },
      { _id: "c1", chunkIndex: 1, text: "chunk one", sectionTitle: null, pageStart: 2, pageEnd: 3 },
      {
        _id: "c2",
        chunkIndex: 2,
        text: "chunk two",
        sectionTitle: null,
        pageStart: 4,
        pageEnd: 4,
      },
    ]),
    ...overrides,
  };
}

describe("createRetriever", () => {
  it("returns chunks sorted by score", async () => {
    const deps = makeDeps();
    const retriever = createRetriever(deps);
    const result = await retriever.retrieve("question?", "user1", "doc1");

    expect(result).toHaveLength(3);
    expect(result[0]!.score).toBe(0.9);
    expect(result[1]!.score).toBe(0.7);
    expect(result[2]!.score).toBe(0.5);
    expect(result[0]!.text).toBe("chunk zero");
    expect(result[0]!.sectionTitle).toBe("Intro");
  });

  it("skips chunks missing from MongoDB", async () => {
    const deps = makeDeps({
      getChunks: vi
        .fn()
        .mockResolvedValue([
          { _id: "c0", chunkIndex: 0, text: "chunk zero", pageStart: 1, pageEnd: 1 },
        ]),
    });
    const retriever = createRetriever(deps);
    const result = await retriever.retrieve("question?", "user1", "doc1");

    expect(result).toHaveLength(1);
    expect(result[0]!.chunkIndex).toBe(0);
  });

  it("passes topK to vector search", async () => {
    const searchFn = vi.fn().mockResolvedValue([]);
    const deps = makeDeps({ search: searchFn });
    const retriever = createRetriever(deps);
    await retriever.retrieve("question?", "user1", "doc1", { topK: 3 });

    expect(searchFn).toHaveBeenCalledWith(fakeVector, expect.objectContaining({ topK: 3 }));
  });

  it("returns empty when document has no active version", async () => {
    const deps = makeDeps({ getActiveVersion: vi.fn().mockResolvedValue(null) });
    const retriever = createRetriever(deps);
    const result = await retriever.retrieve("question?", "user1", "doc1");
    expect(result).toHaveLength(0);
  });

  it("returns empty when vector search returns no results", async () => {
    const deps = makeDeps({ search: vi.fn().mockResolvedValue([]) });
    const retriever = createRetriever(deps);
    const result = await retriever.retrieve("question?", "user1", "doc1");
    expect(result).toHaveLength(0);
    expect(deps.getChunks).not.toHaveBeenCalled();
  });

  it("omits sectionTitle when chunk has none", async () => {
    const deps = makeDeps();
    const retriever = createRetriever(deps);
    const result = await retriever.retrieve("question?", "user1", "doc1");
    expect(result[1]).not.toHaveProperty("sectionTitle");
  });

  it("defaults to null page numbers when chunk has none", async () => {
    const deps = makeDeps({
      getChunks: vi
        .fn()
        .mockResolvedValue([
          { _id: "c0", chunkIndex: 0, text: "no pages", pageStart: null, pageEnd: null },
        ]),
      search: vi.fn().mockResolvedValue([{ id: "a", score: 0.8, payload: { chunkIndex: 0 } }]),
    });
    const retriever = createRetriever(deps);
    const result = await retriever.retrieve("q", "u1", "d1");
    expect(result[0]!.pageStart).toBe(0);
    expect(result[0]!.pageEnd).toBe(0);
  });

  it("passes page spans on, and leaves them out for chunks stored without them", async () => {
    const pageSpans = [
      { page: 2, start: 0, end: 5 },
      { page: 3, start: 6, end: 9 },
    ];
    const deps = makeDeps({
      getChunks: vi.fn().mockResolvedValue([
        { _id: "c0", chunkIndex: 0, text: "chunk one", pageStart: 2, pageEnd: 3, pageSpans },
        { _id: "c1", chunkIndex: 1, text: "chunk two", pageStart: 3, pageEnd: 3 },
      ]),
    });
    const result = await createRetriever(deps).retrieve("q", "u1", "d1");
    expect(result[0]!.pageSpans).toEqual(pageSpans);
    expect(result[1]).not.toHaveProperty("pageSpans");
  });

  it("passes userId and documentId to search", async () => {
    const searchFn = vi.fn().mockResolvedValue([]);
    const deps = makeDeps({ search: searchFn });
    const retriever = createRetriever(deps);
    await retriever.retrieve("q", "user42", "doc99");
    expect(searchFn).toHaveBeenCalledWith(
      fakeVector,
      expect.objectContaining({ userId: "user42", documentId: "doc99" }),
    );
  });

  it("merges keyword and vector rankings when keyword search is available", async () => {
    const search = vi.fn().mockResolvedValue([
      { id: "a", score: 0.9, payload: { chunkIndex: 0 } },
      { id: "b", score: 0.8, payload: { chunkIndex: 1 } },
    ]);
    const searchSparse = vi.fn().mockResolvedValue([
      { id: "c", score: 7, payload: { chunkIndex: 2 } },
      { id: "b", score: 5, payload: { chunkIndex: 1 } },
    ]);
    const retriever = createRetriever(makeDeps({ search, searchSparse }));
    const result = await retriever.retrieve("VLV-103 price", "user1", "doc1", { topK: 2 });

    // b is ranked by both searches, so it comes first; a and c tie and a wins on dense order.
    expect(result.map((r) => r.chunkIndex)).toEqual([1, 0]);
    // Each search is asked for a larger pool than topK, filtered to the same document.
    expect(search.mock.calls[0]![1]).toMatchObject({ documentId: "doc1", topK: 20 });
    expect(searchSparse.mock.calls[0]![1]).toMatchObject({ documentId: "doc1", topK: 20 });
    expect(searchSparse.mock.calls[0]![0].values.every((v: number) => v === 1)).toBe(true);
  });

  it("stays dense-only when no keyword search is given", async () => {
    const deps = makeDeps();
    await createRetriever(deps).retrieve("q", "user1", "doc1", { topK: 3 });
    expect((deps.search as ReturnType<typeof vi.fn>).mock.calls[0]![1].topK).toBe(3);
  });
});
