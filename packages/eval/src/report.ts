import type { ChunkOptions } from "@docmind/ai-rag";
import type { AnswerOutcome, AnswerScores, RetrievalScores } from "./metrics.js";
import type { RetrievalRun } from "./pipeline.js";

export interface EvalConfig {
  embeddingModel: string;
  dimensions: number;
  chatModel: string | null;
  chunk: ChunkOptions;
  retrievalTopK: number;
  /** Fingerprints of the corpus and the questions. */
  corpus: string;
  questions: string;
}

export interface EvalResult {
  createdAt: string;
  config: EvalConfig;
  chunks: Record<string, number>;
  retrieval: {
    overall: RetrievalScores;
    byDoc: Record<string, RetrievalScores>;
    byType: Record<string, RetrievalScores>;
    questions: RetrievalRun[];
  };
  answers?: {
    overall: AnswerScores;
    byDoc: Record<string, AnswerScores>;
    questions: (AnswerOutcome & { doc: string; answer: string; hiddenAnswer?: string })[];
  };
}

/** Groups items by a key and scores each group, keeping the first-seen order of keys. */
export function scoreGroups<T, S>(
  items: readonly T[],
  keyOf: (item: T) => string,
  score: (group: T[]) => S,
): Record<string, S> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return Object.fromEntries([...groups].map(([key, group]) => [key, score(group)]));
}

const pct = (value: number) => `${(value * 100).toFixed(0)}%`.padStart(5);
const num = (value: number) => value.toFixed(2).padStart(5);

/** "+5" or "-12" percentage points, blank when unchanged. */
function delta(now: number, before: number | undefined, asPercent = true): string {
  if (before === undefined) return "";
  const diff = asPercent
    ? Math.round((now - before) * 100)
    : Math.round((now - before) * 100) / 100;
  if (diff === 0) return "";
  return `${diff > 0 ? "+" : ""}${diff}`;
}

function retrievalRow(label: string, s: RetrievalScores, base?: RetrievalScores): string {
  const cells = [
    `${pct(s.hitAt[1])} ${delta(s.hitAt[1], base?.hitAt[1]).padEnd(4)}`,
    `${pct(s.hitAt[3])} ${delta(s.hitAt[3], base?.hitAt[3]).padEnd(4)}`,
    `${pct(s.hitAt[5])} ${delta(s.hitAt[5], base?.hitAt[5]).padEnd(4)}`,
    `${pct(s.completeAt5)} ${delta(s.completeAt5, base?.completeAt5).padEnd(4)}`,
    `${num(s.mrr)} ${delta(s.mrr, base?.mrr, false).padEnd(5)}`,
  ];
  return `  ${label.padEnd(22)}${String(s.questions).padStart(3)}  ${cells.join("  ")}`;
}

/** Why two results can't be compared, or null when they can. */
export function incomparable(a: EvalConfig, b: EvalConfig): string | null {
  if (a.corpus !== b.corpus) return "the corpus changed";
  if (a.questions !== b.questions) return "the questions changed";
  return null;
}

export function formatReport(result: EvalResult, baseline?: EvalResult): string {
  const lines: string[] = [];
  const { config } = result;
  const why = baseline ? incomparable(config, baseline.config) : null;
  const base = baseline && !why ? baseline : undefined;

  lines.push(
    `Velox evaluation: ${config.embeddingModel} at ${config.dimensions} dimensions, chunks of ${config.chunk.targetTokens} tokens`,
  );
  lines.push(
    `Chunks per document: ${Object.entries(result.chunks)
      .map(([doc, n]) => `${doc} ${n}`)
      .join(", ")}`,
  );
  if (baseline) {
    lines.push(
      why
        ? `Not compared with the baseline: ${why}.`
        : `Changes are against the baseline from ${baseline.createdAt.slice(0, 10)}, in percentage points.`,
    );
  }

  lines.push(
    "",
    "RETRIEVAL                 n    hit@1       hit@3       hit@5       all@5       MRR",
  );
  const r = result.retrieval;
  lines.push(retrievalRow("overall", r.overall, base?.retrieval.overall));
  for (const [doc, s] of Object.entries(r.byDoc)) {
    lines.push(retrievalRow(`doc: ${doc}`, s, base?.retrieval.byDoc[doc]));
  }
  for (const [type, s] of Object.entries(r.byType)) {
    lines.push(retrievalRow(`type: ${type}`, s, base?.retrieval.byType[type]));
  }

  const misses = r.questions.filter((q) => q.firstRelevantRank === null || q.firstRelevantRank > 5);
  if (misses.length) {
    lines.push("", "Not in the top 5 (the chat would not see the evidence):");
    for (const q of misses) {
      const where =
        q.firstRelevantRank === null
          ? `not in the top ${config.retrievalTopK}`
          : `rank ${q.firstRelevantRank}`;
      lines.push(`  ${q.id.padEnd(8)}${where}`);
    }
  }

  if (result.answers) {
    const a = result.answers.overall;
    const b = base?.answers?.overall;
    lines.push("", `ANSWERS (${config.chatModel})`);
    lines.push(
      `  correct answers        ${pct(a.correct)} ${delta(a.correct, b?.correct)}   of ${a.answerable} answerable questions`,
    );
    lines.push(
      `  wrongly refused        ${pct(a.falseRefusals)} ${delta(a.falseRefusals, b?.falseRefusals)}`,
    );
    lines.push(
      `  correctly refused      ${pct(a.correctRefusals)} ${delta(a.correctRefusals, b?.correctRefusals)}   of ${a.unanswerable} unanswerable questions`,
    );
    lines.push(
      `  citation precision     ${pct(a.citationPrecision)} ${delta(a.citationPrecision, b?.citationPrecision)}   of ${a.citations} citations`,
    );
    lines.push(
      `  quotes dropped         ${String(a.droppedQuotes).padStart(5)}    answers hidden for it: ${a.unverified}`,
    );
    if (a.failed) lines.push(`  failed after retries   ${a.failed}`);
    const wrong = result.answers.questions.filter((q) => !q.correct);
    if (wrong.length) {
      lines.push("", "Wrong answers:");
      for (const q of wrong) {
        const reason = q.failed
          ? "generation failed"
          : !q.answerable
            ? "answered instead of refusing"
            : q.refused
              ? q.refusalCause === "unverified"
                ? q.droppedQuotes.length
                  ? `answer hidden: ${q.droppedQuotes.length} quote(s) failed verification`
                  : "answer hidden: it had no citations"
                : "refused: the model found nothing"
              : `missing ${q.missing.map((m) => (Array.isArray(m) ? m.join(" / ") : m)).join(", ")}`;
        lines.push(`  ${q.id.padEnd(8)}${reason}`);
      }
    }
  }
  return lines.join("\n");
}
