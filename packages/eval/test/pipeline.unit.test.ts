import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { EmbeddingProvider, Generator } from "@docmind/ai-rag";
import { NO_ANSWER_TEXT, type ChatEvent } from "@docmind/shared";
import { loadCorpus, loadQuestions } from "../src/dataset.js";
import { createCachedEmbedder } from "../src/embedding-cache.js";
import { cosine } from "../src/memory-index.js";
import { retrievalScores } from "../src/metrics.js";
import {
  answerOnce,
  buildIndex,
  createDropLog,
  runAnswers,
  runRetrieval,
} from "../src/pipeline.js";

/** Bag-of-words vectors: deterministic and offline. Too crude to judge ranking quality. */
function fakeEmbedder(): EmbeddingProvider & { calls: number } {
  const dims = 256;
  const embed = (text: string) => {
    const v = new Array<number>(dims).fill(0);
    for (const word of text.toLowerCase().match(/[a-z0-9]+(?:-[0-9]+)?/g) ?? []) {
      let h = 0;
      for (const ch of word) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      v[h % dims] = (v[h % dims] as number) + 1;
    }
    return v;
  };
  const fake = {
    model: "fake",
    dimensions: dims,
    calls: 0,
    async embedDocuments(texts: string[]) {
      fake.calls += texts.length;
      return texts.map(embed);
    },
    async embedQuery(text: string) {
      fake.calls += 1;
      return embed(text);
    },
  };
  return fake;
}

const corpus = loadCorpus();
const questions = loadQuestions();
const temp = mkdtempSync(path.join(tmpdir(), "velox-eval-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

describe("cosine", () => {
  it("is 1 for the same direction and 0 for orthogonal or empty vectors", () => {
    expect(cosine([1, 2], [2, 4])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 3])).toBe(0);
    expect(cosine([0, 0], [1, 1])).toBe(0);
  });
});

describe("retrieval over the corpus", () => {
  it("indexes every document and ranks every chunk of the asked document", async () => {
    const { index, retriever } = await buildIndex(corpus, fakeEmbedder());
    const largest = Math.max(...corpus.map((d) => index.chunkCount(d.id)));
    for (const doc of corpus) expect(index.chunkCount(doc.id)).toBeGreaterThan(0);

    // With top-k covering whole documents, every evidence passage must turn up somewhere.
    const runs = await runRetrieval(questions, retriever, largest);
    expect(runs).toHaveLength(questions.filter((q) => q.type !== "unanswerable").length);
    for (const run of runs) {
      expect(run.chunkIndexes).toHaveLength(index.chunkCount(run.doc));
      expect(
        run.evidenceRanks.every((r) => r !== null),
        run.id,
      ).toBe(true);
    }
  });
});

describe("hybrid retrieval", () => {
  it("ranks evidence for code questions higher than the same vectors alone", async () => {
    const codeQuestions = questions.filter(
      (q) => q.type === "exact-code" || q.type === "multi-part",
    );
    const mrr = async (mode: "dense" | "hybrid") => {
      const { retriever } = await buildIndex(corpus, fakeEmbedder(), undefined, mode);
      return retrievalScores(await runRetrieval(codeQuestions, retriever, 10)).mrr;
    };
    expect(await mrr("hybrid")).toBeGreaterThan(await mrr("dense"));
  });

  it("leaves dense mode without keyword search", async () => {
    const { index } = await buildIndex(corpus.slice(0, 1), fakeEmbedder());
    expect(index.retrieverDeps().searchSparse).toBeUndefined();
    expect(index.retrieverDeps(true).searchSparse).toBeTypeOf("function");
  });
});

describe("embedding cache", () => {
  it("serves repeated texts from the file without calling the provider again", async () => {
    const file = path.join(temp, "cache.json");
    const inner = fakeEmbedder();
    const first = createCachedEmbedder(inner, file);
    const vectors = await first.embedDocuments(["a b", "c d", "a b"]);
    await first.embedQuery("a b");
    expect(inner.calls).toBe(3); // "a b" twice as a document is one call; as a query it is another
    expect(first.misses()).toBe(3);
    first.save();

    const second = createCachedEmbedder(inner, file);
    expect(await second.embedDocuments(["a b", "c d"])).toEqual(vectors.slice(0, 2));
    expect(await second.embedQuery("a b")).toEqual(vectors[0]);
    expect(inner.calls).toBe(3);
    expect(second.hits()).toBe(3);
  });
});

describe("embedding cache after a failure", () => {
  it("keeps the batches that succeeded, so the next run continues from there", async () => {
    const file = path.join(temp, "partial.json");
    const inner = fakeEmbedder();
    let allowed = 2;
    const flaky = {
      ...inner,
      async embedDocuments(texts: string[]) {
        if (allowed-- <= 0) throw new Error("429 rate limited");
        return inner.embedDocuments(texts);
      },
    };
    const texts = ["t1", "t2", "t3", "t4", "t5"];
    await expect(createCachedEmbedder(flaky, file, 2).embedDocuments(texts)).rejects.toThrow("429");

    const again = createCachedEmbedder(inner, file, 2);
    const before = inner.calls;
    await again.embedDocuments(texts);
    expect(again.hits()).toBe(4);
    expect(inner.calls - before).toBe(1);
  });
});

describe("answers", () => {
  const scripted = (events: ChatEvent[][]): Generator & { calls: number } => {
    const g = {
      calls: 0,
      async *generate() {
        const next = events[Math.min(g.calls, events.length - 1)] as ChatEvent[];
        g.calls += 1;
        yield* next;
      },
    };
    return g;
  };

  it("collects the text, citations and refusals the user would see", async () => {
    const { retriever } = await buildIndex(corpus, fakeEmbedder());
    const q = questions.find((x) => x.id === "cat-01")!;
    const [top] = await retriever.retrieve(q.question, "eval-user", q.doc, { topK: 1 });

    const answered = await answerOnce(
      q,
      retriever,
      scripted([
        [
          { type: "chunk", text: "It costs Rs 4,060" },
          {
            type: "citation",
            index: 1,
            chunkId: top!.chunkId,
            documentId: q.doc,
            page: null,
            quote: "x",
          },
          { type: "chunk", text: "[1]." },
          { type: "done", citations: [] },
        ],
      ]),
    );
    expect(answered).toMatchObject({
      text: "It costs Rs 4,060[1].",
      refused: false,
      failed: false,
    });
    expect(answered.citedChunks).toEqual([top!.text]);

    const refused = await answerOnce(
      q,
      retriever,
      scripted([
        [
          { type: "chunk", text: NO_ANSWER_TEXT },
          { type: "done", citations: [] },
        ],
      ]),
    );
    expect(refused).toMatchObject({ refused: true, discarded: "", droppedQuotes: [] });

    // An answer whose quotes all fail is shown, then replaced by the no-answer message.
    const drops = createDropLog();
    drops.record({ quote: "left over from an earlier question" });
    const hidden = await answerOnce(
      q,
      retriever,
      {
        async *generate() {
          drops.record({ quote: "Rs 4060 each" });
          yield { type: "chunk", text: "It costs Rs 4,060." } as ChatEvent;
          yield { type: "replace", text: NO_ANSWER_TEXT } as ChatEvent;
          yield { type: "done", citations: [] } as ChatEvent;
        },
      },
      drops.take,
    );
    expect(hidden).toMatchObject({
      refused: true,
      discarded: "It costs Rs 4,060.",
      droppedQuotes: ["Rs 4060 each"],
    });
  });

  it("retries a failed answer and waits between questions", async () => {
    const { retriever } = await buildIndex(corpus, fakeEmbedder());
    const waits: number[] = [];
    const generator = scripted([
      [
        { type: "error", message: "rate limited" },
        { type: "done", citations: [] },
      ],
      [
        { type: "chunk", text: "fine" },
        { type: "done", citations: [] },
      ],
    ]);
    const runs = await runAnswers(questions.slice(0, 2), retriever, generator, {
      delayMs: 100,
      retryDelayMs: 500,
      retries: 2,
      sleep: async (ms) => void waits.push(ms),
    });
    expect(runs.get(questions[0]!.id)).toMatchObject({ text: "fine", failed: false });
    expect(waits).toEqual([500, 100]);
    expect(generator.calls).toBe(3);
  });

  it("stops asking once told to, without counting the failed answer", async () => {
    const { retriever } = await buildIndex(corpus, fakeEmbedder());
    let stop = false;
    const generator = {
      calls: 0,
      async *generate() {
        generator.calls += 1;
        if (generator.calls === 2) {
          stop = true;
          yield { type: "error", message: "quota" } as ChatEvent;
        } else {
          yield { type: "chunk", text: "fine" } as ChatEvent;
        }
        yield { type: "done", citations: [] } as ChatEvent;
      },
    };
    const runs = await runAnswers(questions.slice(0, 4), retriever, generator, {
      delayMs: 0,
      retryDelayMs: 0,
      retries: 2,
      shouldStop: () => stop,
      sleep: async () => undefined,
    });
    expect([...runs.keys()]).toEqual([questions[0]!.id]);
    expect(generator.calls).toBe(2);
  });
});
