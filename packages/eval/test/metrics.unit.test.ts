import { describe, expect, it } from "vitest";
import type { EvalQuestion } from "../src/dataset.js";
import {
  answerScores,
  combinePasses,
  meets,
  rankEvidence,
  retrievalScores,
  scoreAnswer,
  type AnswerRun,
} from "../src/metrics.js";
import { containsEvidence, includesTerm, normalize, stripCitationMarkers } from "../src/text.js";

describe("text matching", () => {
  it("normalises case, spacing, rupee signs, percent signs and digit grouping", () => {
    expect(normalize("  Unit price:\n ₹4,060 and 8%  ")).toBe("unit price: rs 4060 and 8 percent");
    expect(normalize("Rs 1,00,000")).toBe("rs 100000");
  });

  it("finds evidence across line breaks and formatting", () => {
    expect(
      containsEvidence(
        "VLV-122 Check valve, 1/2 inch\n\nUnit price: Rs 4,060.",
        "vlv-122 check valve, 1/2 inch unit price",
      ),
    ).toBe(true);
    expect(containsEvidence("VLV-122 Check valve", "VLV-123")).toBe(false);
  });

  it("matches numbers only as whole numbers", () => {
    expect(includesTerm("It takes 19 days.", "9 days")).toBe(false);
    expect(includesTerm("It takes 9 days.", "9 days")).toBe(true);
    expect(includesTerm("Up to 500 units", "50")).toBe(false);
    expect(includesTerm("Price: Rs 4,060.", "4060")).toBe(true);
    expect(includesTerm("costs ₹4060", "rs 4060")).toBe(true);
  });

  it("lets a term that ends in letters match a longer word", () => {
    expect(includesTerm("It must be declined.", "declin")).toBe(true);
    expect(includesTerm("undeclined", "declin")).toBe(false);
  });

  it("checks one-of requirements", () => {
    expect(meets("about 2 hours", ["two hours", "2 hours"])).toBe(true);
    expect(meets("about 3 hours", ["two hours", "2 hours"])).toBe(false);
  });

  it("strips citation markers", () => {
    expect(stripCitationMarkers("It is Rs 302[1] and 128[2][3].")).toBe("It is Rs 302 and 128.");
  });
});

describe("retrieval scores", () => {
  const chunks = [{ text: "alpha" }, { text: "bravo" }, { text: "charlie" }, { text: "delta" }];

  it("ranks each evidence passage by the first chunk that holds it", () => {
    expect(rankEvidence("q", chunks, ["charlie", "bravo", "echo"])).toEqual({
      id: "q",
      evidenceRanks: [3, 2, null],
      firstRelevantRank: 2,
    });
    expect(rankEvidence("q", chunks, ["echo"]).firstRelevantRank).toBeNull();
  });

  it("computes hit rates, completeness and MRR", () => {
    const scores = retrievalScores([
      { id: "a", evidenceRanks: [1], firstRelevantRank: 1 },
      { id: "b", evidenceRanks: [3, 7], firstRelevantRank: 3 },
      { id: "c", evidenceRanks: [null], firstRelevantRank: null },
      { id: "d", evidenceRanks: [2, 4], firstRelevantRank: 2 },
    ]);
    expect(scores.questions).toBe(4);
    expect(scores.hitAt).toEqual({ 1: 0.25, 3: 0.75, 5: 0.75 });
    expect(scores.completeAt5).toBe(0.5);
    expect(scores.mrr).toBeCloseTo((1 + 1 / 3 + 0 + 1 / 2) / 4);
  });

  it("scores an empty set as zero", () => {
    expect(retrievalScores([]).mrr).toBe(0);
  });
});

describe("answer scores", () => {
  const answerable: EvalQuestion = {
    id: "cat-01",
    doc: "catalogue",
    type: "exact-code",
    question: "What is the unit price of VLV-122?",
    evidence: ["VLV-122 Check valve"],
    mustInclude: ["4060", ["Vel Brass", "VBI"]],
  };
  const unanswerable: EvalQuestion = {
    ...answerable,
    id: "cat-16",
    type: "unanswerable",
    evidence: [],
    mustInclude: [],
  };
  const run = (over: Partial<AnswerRun>): AnswerRun => ({
    text: "",
    refused: false,
    failed: false,
    citedChunks: [],
    droppedQuotes: [],
    discarded: "",
    ...over,
  });

  it("marks an answer correct when every requirement is met", () => {
    const outcome = scoreAnswer(
      answerable,
      run({
        text: "It costs Rs 4,060[1] and comes from Vel Brass[1].",
        citedChunks: ["VLV-122 Check valve, 1/2 inch ...", "HNG-101 Pivot hinge"],
      }),
    );
    expect(outcome).toMatchObject({
      correct: true,
      missing: [],
      citations: 2,
      supportedCitations: 1,
    });
  });

  it("lists what a wrong answer is missing", () => {
    const outcome = scoreAnswer(answerable, run({ text: "It costs Rs 4,060." }));
    expect(outcome.correct).toBe(false);
    expect(outcome.missing).toEqual([["Vel Brass", "VBI"]]);
  });

  it("treats a refusal as wrong for answerable questions and right for unanswerable ones", () => {
    expect(scoreAnswer(answerable, run({ refused: true })).correct).toBe(false);
    expect(scoreAnswer(unanswerable, run({ refused: true })).correct).toBe(true);
    expect(scoreAnswer(unanswerable, run({ text: "It costs Rs 500." })).correct).toBe(false);
  });

  it("tells a model refusal from an answer hidden for failed quotes", () => {
    expect(scoreAnswer(answerable, run({ refused: true })).refusalCause).toBe("model");
    const hidden = scoreAnswer(
      answerable,
      run({ refused: true, discarded: "It costs Rs 4,060.", droppedQuotes: ["Rs 4060 each"] }),
    );
    expect(hidden).toMatchObject({ refusalCause: "unverified", droppedQuotes: ["Rs 4060 each"] });
    expect(answerScores([hidden])).toMatchObject({ unverified: 1, droppedQuotes: 1 });
    expect(scoreAnswer(answerable, run({ text: "Rs 4060 from VBI" })).refusalCause).toBeNull();
  });

  it("never counts a failed generation as correct", () => {
    expect(scoreAnswer(unanswerable, run({ failed: true, refused: true })).correct).toBe(false);
  });

  it("totals the outcomes", () => {
    const outcomes = [
      scoreAnswer(
        answerable,
        run({ text: "Rs 4060 from VBI", citedChunks: ["VLV-122 Check valve"] }),
      ),
      scoreAnswer(answerable, run({ refused: true })),
      scoreAnswer(unanswerable, run({ refused: true })),
      scoreAnswer(unanswerable, run({ failed: true })),
    ];
    expect(answerScores(outcomes)).toEqual({
      answerable: 2,
      correct: 0.5,
      falseRefusals: 0.5,
      unanswerable: 2,
      correctRefusals: 0.5,
      unverified: 0,
      droppedQuotes: 0,
      failed: 1,
      citations: 1,
      citationPrecision: 1,
    });
  });
});

describe("combinePasses", () => {
  const outcome = (id: string, correct: boolean) =>
    ({ id, correct, answerable: true, refused: false }) as Parameters<
      typeof combinePasses
    >[0][0][0];

  it("counts right runs per question and shows a wrong run when there is one", () => {
    const passes = [
      [outcome("a", true), outcome("b", false)],
      [outcome("a", false), outcome("b", false)],
      [outcome("a", true), outcome("b", false)],
    ];
    const combined = combinePasses(passes);
    expect(combined.map((c) => [c.shown.id, c.correctRuns, c.runs, c.shown.correct])).toEqual([
      ["a", 2, 3, false],
      ["b", 0, 3, false],
    ]);
    expect(combinePasses([[outcome("a", true)]])[0]).toMatchObject({ correctRuns: 1, runs: 1 });
  });
});
