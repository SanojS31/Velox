import type { EvalQuestion, Requirement } from "./dataset.js";
import { containsEvidence, includesTerm, stripCitationMarkers } from "./text.js";

export const HIT_KS = [1, 3, 5] as const;

export interface RetrievalOutcome {
  id: string;
  /** For each evidence passage, the 1-based rank of the first retrieved chunk holding it, or null. */
  evidenceRanks: (number | null)[];
  /** The rank of the first chunk that holds any evidence, or null when none was retrieved. */
  firstRelevantRank: number | null;
}

/** Ranks the evidence of one question against the chunks retrieved for it, best first. */
export function rankEvidence(
  id: string,
  retrieved: readonly { text: string }[],
  evidence: readonly string[],
): RetrievalOutcome {
  const evidenceRanks = evidence.map((e) => {
    const index = retrieved.findIndex((chunk) => containsEvidence(chunk.text, e));
    return index === -1 ? null : index + 1;
  });
  const found = evidenceRanks.filter((r): r is number => r !== null);
  return { id, evidenceRanks, firstRelevantRank: found.length ? Math.min(...found) : null };
}

export interface RetrievalScores {
  questions: number;
  /** Share of questions with a relevant chunk in the top k. */
  hitAt: Record<(typeof HIT_KS)[number], number>;
  /** Share of questions with every evidence passage in the top 5, which multi-part questions need. */
  completeAt5: number;
  /** Mean reciprocal rank of the first relevant chunk (0 when none was found). */
  mrr: number;
}

const share = (count: number, total: number): number => (total === 0 ? 0 : count / total);

export function retrievalScores(outcomes: readonly RetrievalOutcome[]): RetrievalScores {
  const n = outcomes.length;
  const within = (o: RetrievalOutcome, k: number) =>
    o.firstRelevantRank !== null && o.firstRelevantRank <= k;
  return {
    questions: n,
    hitAt: {
      1: share(outcomes.filter((o) => within(o, 1)).length, n),
      3: share(outcomes.filter((o) => within(o, 3)).length, n),
      5: share(outcomes.filter((o) => within(o, 5)).length, n),
    },
    completeAt5: share(
      outcomes.filter((o) => o.evidenceRanks.every((r) => r !== null && r <= 5)).length,
      n,
    ),
    mrr: share(
      outcomes.reduce((sum, o) => sum + (o.firstRelevantRank ? 1 / o.firstRelevantRank : 0), 0),
      n,
    ),
  };
}

/** Whether an answer meets one requirement: the term, or any of the listed terms. */
export function meets(answer: string, requirement: Requirement): boolean {
  const terms = Array.isArray(requirement) ? requirement : [requirement];
  return terms.some((term) => includesTerm(answer, term));
}

export interface AnswerRun {
  /** The final text the user would see. */
  text: string;
  /** True when the app said it could not find an answer. */
  refused: boolean;
  /** True when generation failed, even after retries. */
  failed: boolean;
  /** The text of the chunk each verified citation points to. */
  citedChunks: string[];
  /** Quotes the app removed because they are not in their source. */
  droppedQuotes: string[];
  /** Text that was shown and then replaced by the no-answer message, if any. */
  discarded: string;
}

/**
 * Why the user saw the no-answer message: the model said it found nothing, or it answered but no
 * quote survived verification, so the app hid the answer.
 */
export type RefusalCause = "model" | "unverified";

export function refusalCause(run: AnswerRun): RefusalCause | null {
  if (!run.refused) return null;
  return run.discarded.trim() || run.droppedQuotes.length ? "unverified" : "model";
}

export interface AnswerOutcome {
  id: string;
  answerable: boolean;
  /** Answerable: every requirement met. Unanswerable: the app declined to answer. */
  correct: boolean;
  refused: boolean;
  refusalCause: RefusalCause | null;
  failed: boolean;
  missing: Requirement[];
  citations: number;
  /** Citations whose chunk holds some of the question's evidence. */
  supportedCitations: number;
  droppedQuotes: string[];
}

export function scoreAnswer(question: EvalQuestion, run: AnswerRun): AnswerOutcome {
  const answerable = question.type !== "unanswerable";
  const text = stripCitationMarkers(run.text);
  const missing =
    answerable && !run.refused ? question.mustInclude.filter((r) => !meets(text, r)) : [];
  const correct = run.failed
    ? false
    : answerable
      ? !run.refused && missing.length === 0
      : run.refused;
  const supportedCitations = run.citedChunks.filter((chunk) =>
    question.evidence.some((e) => containsEvidence(chunk, e)),
  ).length;
  return {
    id: question.id,
    answerable,
    correct,
    refused: run.refused,
    refusalCause: refusalCause(run),
    failed: run.failed,
    missing: answerable && run.refused ? question.mustInclude : missing,
    citations: run.citedChunks.length,
    supportedCitations,
    droppedQuotes: run.droppedQuotes,
  };
}

export interface AnswerScores {
  answerable: number;
  /** Share of answerable questions answered with every required fact. */
  correct: number;
  /** Share of answerable questions the app declined to answer. */
  falseRefusals: number;
  unanswerable: number;
  /** Share of unanswerable questions the app correctly declined. */
  correctRefusals: number;
  /** Answers hidden because no quote survived verification. */
  unverified: number;
  /** Quotes removed because they were not in their source. */
  droppedQuotes: number;
  failed: number;
  citations: number;
  /** Share of citations on answerable questions that point to a chunk with the evidence. */
  citationPrecision: number;
}

export function answerScores(outcomes: readonly AnswerOutcome[]): AnswerScores {
  const answerable = outcomes.filter((o) => o.answerable);
  const unanswerable = outcomes.filter((o) => !o.answerable);
  const cited = answerable.reduce((sum, o) => sum + o.citations, 0);
  return {
    answerable: answerable.length,
    correct: share(answerable.filter((o) => o.correct).length, answerable.length),
    falseRefusals: share(answerable.filter((o) => o.refused).length, answerable.length),
    unanswerable: unanswerable.length,
    correctRefusals: share(unanswerable.filter((o) => o.correct).length, unanswerable.length),
    unverified: outcomes.filter((o) => o.refusalCause === "unverified").length,
    droppedQuotes: outcomes.reduce((sum, o) => sum + o.droppedQuotes.length, 0),
    failed: outcomes.filter((o) => o.failed).length,
    citations: cited,
    citationPrecision: share(
      answerable.reduce((sum, o) => sum + o.supportedCitations, 0),
      cited,
    ),
  };
}

export interface RepeatedOutcome<T extends AnswerOutcome> {
  /** A wrong run when there was one, so the report shows what went wrong; otherwise the last run. */
  shown: T;
  runs: number;
  correctRuns: number;
}

/**
 * Combines several passes over the same questions. A question that is right in some passes and
 * wrong in others is flaky: the model, not the pipeline, decided the result.
 */
export function combinePasses<T extends AnswerOutcome>(
  passes: readonly T[][],
): RepeatedOutcome<T>[] {
  const byId = new Map<string, T[]>();
  for (const pass of passes) {
    for (const outcome of pass) byId.set(outcome.id, [...(byId.get(outcome.id) ?? []), outcome]);
  }
  return [...byId.values()].map((runs) => ({
    shown: runs.find((o) => !o.correct) ?? (runs.at(-1) as T),
    runs: runs.length,
    correctRuns: runs.filter((o) => o.correct).length,
  }));
}
