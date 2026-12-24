import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildApiReference } from "../src/corpus/api-reference.js";
import { buildCatalogue } from "../src/corpus/catalogue.js";
import { CORPUS_DIR, loadCorpus, loadQuestions, QUESTION_TYPES } from "../src/dataset.js";
import { meets } from "../src/metrics.js";
import { chunkDocument } from "../src/pipeline.js";
import { containsEvidence } from "../src/text.js";

const corpus = loadCorpus();
const questions = loadQuestions();
const chunksByDoc = new Map(
  await Promise.all(corpus.map(async (d) => [d.id, await chunkDocument(d)] as const)),
);

describe("generated corpus", () => {
  it("matches the committed files (run `pnpm --filter @docmind/eval corpus` after changing a generator)", () => {
    // Git on Windows may check the files out with CRLF.
    const committed = (file: string) =>
      readFileSync(path.join(CORPUS_DIR, file), "utf8").replace(/\r\n/g, "\n");
    expect(committed("catalogue.md")).toBe(buildCatalogue());
    expect(committed("api-reference.md")).toBe(buildApiReference());
  });

  it("gives every document enough chunks for ranking to mean something", () => {
    for (const [doc, chunks] of chunksByDoc) {
      expect(chunks.length, doc).toBeGreaterThanOrEqual(8);
    }
  });
});

describe("questions", () => {
  it("cover every document and every question type", () => {
    expect(new Set(questions.map((q) => q.doc))).toEqual(new Set(corpus.map((d) => d.id)));
    expect(new Set(questions.map((q) => q.type))).toEqual(new Set(QUESTION_TYPES));
  });

  for (const q of questions.filter((x) => x.type !== "unanswerable")) {
    it(`${q.id}: its evidence is in a chunk, and the chunks hold the expected answer`, () => {
      const chunks = chunksByDoc.get(q.doc) ?? [];
      const evidenceChunks = new Set<string>();
      for (const e of q.evidence) {
        const holding = chunks.filter((c) => containsEvidence(c.text, e));
        expect(holding.length, `"${e}" must be in a chunk`).toBeGreaterThan(0);
        // Evidence that is everywhere would make every retrieval look like a hit.
        expect(holding.length, `"${e}" is too common to judge retrieval`).toBeLessThanOrEqual(2);
        for (const c of holding) evidenceChunks.add(c.text);
      }
      const text = [...evidenceChunks].join("\n");
      for (const requirement of q.mustInclude) {
        expect(meets(text, requirement), `expected answer ${JSON.stringify(requirement)}`).toBe(
          true,
        );
      }
    });
  }

  it("ask about a product code and an endpoint that do not exist", () => {
    const all = corpus.map((d) => d.text).join("\n");
    expect(all).not.toContain("HNG-140");
    expect(all).not.toContain("FST-200");
    expect(all).not.toContain("DELETE /v2/products");
    expect(all.toLowerCase()).not.toContain("graphql");
    expect(all.toLowerCase()).not.toContain("bereavement");
    expect(all.toLowerCase()).not.toContain("dress code");
    const manual = corpus.find((d) => d.id === "manual")!.text.toLowerCase();
    expect(manual).not.toContain("overtime");
    expect(manual).not.toContain("electricity");
  });
});
