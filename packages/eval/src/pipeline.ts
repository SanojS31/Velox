import {
  chunkBlocks,
  chunkEmbeddingText,
  createRetriever,
  DEFAULT_CHUNK_OPTIONS,
  type ChunkOptions,
  type EmbeddingProvider,
  type Generator,
  type RetrievedChunk,
  type Retriever,
} from "@docmind/ai-rag";
import { parseDocument } from "@docmind/parsers";
import { NO_ANSWER_TEXT, type ChunkDraft } from "@docmind/shared";
import type { CorpusDocument, EvalQuestion } from "./dataset.js";
import { createMemoryIndex } from "./memory-index.js";
import { rankEvidence, type AnswerRun, type RetrievalOutcome } from "./metrics.js";

export const EVAL_USER = "eval-user";
/** The number of chunks the chat sends to the model, as in the API. */
export const ANSWER_TOP_K = 5;

/** Parses and chunks a corpus document exactly as the worker does with an uploaded TXT file. */
export async function chunkDocument(
  doc: CorpusDocument,
  options: ChunkOptions = DEFAULT_CHUNK_OPTIONS,
): Promise<ChunkDraft[]> {
  const parsed = await parseDocument("txt", Buffer.from(doc.text, "utf8"));
  return chunkBlocks(parsed.blocks, options);
}

export type RetrievalMode = "dense" | "hybrid";

export async function buildIndex(
  docs: readonly CorpusDocument[],
  embedder: EmbeddingProvider,
  options: ChunkOptions = DEFAULT_CHUNK_OPTIONS,
  mode: RetrievalMode = "dense",
) {
  const index = createMemoryIndex();
  for (const doc of docs) {
    const drafts = await chunkDocument(doc, options);
    const vectors = await embedder.embedDocuments(drafts.map(chunkEmbeddingText));
    index.add(doc.id, drafts, vectors);
  }
  const retriever = createRetriever({ embedder, ...index.retrieverDeps(mode === "hybrid") });
  return { index, retriever };
}

export interface RetrievalRun extends RetrievalOutcome {
  doc: string;
  type: string;
  /** The retrieved chunk indexes, best first. */
  chunkIndexes: number[];
}

export async function runRetrieval(
  questions: readonly EvalQuestion[],
  retriever: Retriever,
  topK: number,
): Promise<RetrievalRun[]> {
  const runs: RetrievalRun[] = [];
  for (const q of questions) {
    if (q.type === "unanswerable") continue;
    const retrieved = await retriever.retrieve(q.question, EVAL_USER, q.doc, { topK });
    runs.push({
      ...rankEvidence(q.id, retrieved, q.evidence),
      doc: q.doc,
      type: q.type,
      chunkIndexes: retrieved.map((c) => c.chunkIndex),
    });
  }
  return runs;
}

export interface AnswerOptions {
  /** Pause between questions, to stay inside the model's free-tier rate limit. */
  delayMs: number;
  /** Pause before retrying a question whose generation failed. */
  retryDelayMs: number;
  retries: number;
  /** When it returns true, no more questions are asked and the answers so far are returned. */
  shouldStop?: () => boolean;
  /** Returns the quotes the generator dropped since it was last called (see createDropLog). */
  takeDropped?: () => string[];
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (done: number, total: number, id: string) => void;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Collects the quotes a generator drops. Pass `record` as the generator's onDroppedQuote, and
 * `take` to answerOnce, which reads the quotes dropped while it ran.
 */
export function createDropLog() {
  let quotes: string[] = [];
  return {
    record: (dropped: { quote: string }) => void quotes.push(dropped.quote),
    take: () => {
      const taken = quotes;
      quotes = [];
      return taken;
    },
  };
}

/** Asks one question the way the chat does, and collects what the user would see. */
export async function answerOnce(
  q: EvalQuestion,
  retriever: Retriever,
  generator: Generator,
  takeDropped: () => string[] = () => [],
): Promise<AnswerRun> {
  const chunks: RetrievedChunk[] = await retriever.retrieve(q.question, EVAL_USER, q.doc, {
    topK: ANSWER_TOP_K,
  });
  if (chunks.length === 0) {
    return {
      text: NO_ANSWER_TEXT,
      refused: true,
      failed: false,
      citedChunks: [],
      droppedQuotes: [],
      discarded: "",
    };
  }
  takeDropped(); // forget anything left over from an earlier question
  const byId = new Map(chunks.map((c) => [c.chunkId, c.text]));
  let text = "";
  let failed = false;
  let discarded = "";
  const citedChunks: string[] = [];
  for await (const event of generator.generate(q.question, chunks, q.doc)) {
    if (event.type === "chunk") text += event.text;
    else if (event.type === "replace") {
      discarded = text;
      text = event.text;
    } else if (event.type === "citation") citedChunks.push(byId.get(event.chunkId) ?? "");
    else if (event.type === "error") failed = true;
  }
  return {
    text,
    refused: !failed && text.trim() === NO_ANSWER_TEXT,
    failed,
    citedChunks,
    droppedQuotes: takeDropped(),
    discarded,
  };
}

export async function runAnswers(
  questions: readonly EvalQuestion[],
  retriever: Retriever,
  generator: Generator,
  options: AnswerOptions,
): Promise<Map<string, AnswerRun>> {
  const sleep = options.sleep ?? defaultSleep;
  const results = new Map<string, AnswerRun>();
  const stop = options.shouldStop ?? (() => false);
  for (const [i, q] of questions.entries()) {
    if (stop()) break;
    if (i > 0) await sleep(options.delayMs);
    let run = await answerOnce(q, retriever, generator, options.takeDropped);
    for (let attempt = 0; run.failed && attempt < options.retries && !stop(); attempt++) {
      await sleep(options.retryDelayMs);
      run = await answerOnce(q, retriever, generator, options.takeDropped);
    }
    if (stop()) break; // this answer failed because of the stop, so it is not a result
    results.set(q.id, run);
    options.onProgress?.(i + 1, questions.length, q.id);
  }
  return results;
}
