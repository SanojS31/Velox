import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { createGeminiEmbedder, createGenerator, DEFAULT_CHUNK_OPTIONS } from "@docmind/ai-rag";
import { DOCUMENTS, fingerprint, loadCorpus, loadQuestions, PACKAGE_DIR } from "./dataset.js";
import { createCachedEmbedder } from "./embedding-cache.js";
import { isDailyQuota, retryHint } from "./quota.js";
import { answerScores, combinePasses, retrievalScores, scoreAnswer } from "./metrics.js";
import { buildIndex, createDropLog, runAnswers, runRetrieval } from "./pipeline.js";
import { formatReport, scoreGroups, type EvalResult, type ScoredAnswer } from "./report.js";

const USAGE = `Usage: pnpm eval [options]

  --answers          also generate answers and score them (uses the chat model; slower)
  --hybrid           keyword (BM25) and vector search merged with rank fusion, instead of vectors only
  --doc <id>         only one document: ${Object.keys(DOCUMENTS).join(", ")}
  --top-k <n>        chunks to retrieve when ranking (default 10)
  --repeat <n>       with --answers, ask every question n times to find flaky answers (default 1)
  --delay <ms>       pause between answers, for the free-tier rate limit (default 4500)
  --update-baseline  save this run as the new baseline.json
  --help             show this text`;

const BASELINE_FILE = path.join(PACKAGE_DIR, "baseline.json");
const RESULTS_DIR = path.join(PACKAGE_DIR, "results");
const CACHE_FILE = path.join(PACKAGE_DIR, ".cache", "embeddings.json");

function loadRootEnv(): void {
  const file = path.resolve(PACKAGE_DIR, "../../.env");
  if (existsSync(file)) process.loadEnvFile(file);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      answers: { type: "boolean", default: false },
      hybrid: { type: "boolean", default: false },
      doc: { type: "string" },
      "top-k": { type: "string", default: "10" },
      delay: { type: "string", default: "4500" },
      repeat: { type: "string", default: "1" },
      "update-baseline": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }

  loadRootEnv();
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey)
    throw new Error("GEMINI_API_KEY is not set. Add it to the .env file at the repository root.");

  const topK = Number(values["top-k"]);
  const delayMs = Number(values.delay);
  const repeat = Number(values.repeat);
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 5)
    throw new Error("--repeat must be from 1 to 5");
  if (!Number.isInteger(topK) || topK < 5 || topK > 50)
    throw new Error("--top-k must be from 5 to 50");
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new Error("--delay must be 0 or more");
  if (values.doc && !(values.doc in DOCUMENTS)) throw new Error(`Unknown document ${values.doc}`);
  if (values.doc && values["update-baseline"]) {
    throw new Error("A baseline must cover every document; drop --doc to update it");
  }

  const corpus = loadCorpus().filter((d) => !values.doc || d.id === values.doc);
  const questions = loadQuestions().filter((q) => !values.doc || q.doc === values.doc);
  const chunk = {
    targetTokens: Number(process.env.CHUNK_TARGET_TOKENS ?? DEFAULT_CHUNK_OPTIONS.targetTokens),
    overlapTokens: Number(process.env.CHUNK_OVERLAP_TOKENS ?? DEFAULT_CHUNK_OPTIONS.overlapTokens),
    minTokens: Number(process.env.CHUNK_MIN_TOKENS ?? DEFAULT_CHUNK_OPTIONS.minTokens),
  };

  const embedder = createCachedEmbedder(
    createGeminiEmbedder({
      apiKey,
      // More patient than the worker: the free tier's per-minute limits reset within a minute.
      maxRetries: 8,
      maxDelayMs: 60_000,
      model: process.env.GEMINI_EMBEDDING_MODEL || undefined,
      dimensions: process.env.GEMINI_EMBEDDING_DIMS
        ? Number(process.env.GEMINI_EMBEDDING_DIMS)
        : undefined,
    }),
    CACHE_FILE,
  );

  try {
    console.log(`Indexing ${corpus.length} documents...`);
    const mode = values.hybrid ? "hybrid" : "dense";
    const { index, retriever } = await buildIndex(corpus, embedder, chunk, mode);

    console.log(`Retrieving for ${questions.length} questions...`);
    const retrieval = await runRetrieval(questions, retriever, topK);

    const chatModel = process.env.GEMINI_CHAT_MODEL || "gemini-3.5-flash-lite";
    const result: EvalResult = {
      createdAt: new Date().toISOString(),
      config: {
        embeddingModel: embedder.model,
        dimensions: embedder.dimensions,
        chatModel: values.answers ? chatModel : null,
        retrieval: mode,
        chunk,
        retrievalTopK: topK,
        corpus: fingerprint(...corpus.map((d) => d.text)),
        questions: fingerprint(JSON.stringify(questions)),
      },
      chunks: Object.fromEntries(corpus.map((d) => [d.id, index.chunkCount(d.id)])),
      retrieval: {
        overall: retrievalScores(retrieval),
        byDoc: scoreGroups(retrieval, (r) => r.doc, retrievalScores),
        byType: scoreGroups(retrieval, (r) => r.type, retrievalScores),
        questions: retrieval,
      },
    };

    if (values.answers) {
      const drops = createDropLog();
      let quotaMessage = "";
      let lastError = "";
      const generator = createGenerator({
        apiKey,
        model: chatModel,
        onDroppedQuote: drops.record,
        onError: (err) => {
          lastError = err instanceof Error ? err.message : String(err);
          if (isDailyQuota(err)) quotaMessage = retryHint(lastError) || "Try again tomorrow.";
        },
      });
      const passes: ScoredAnswer[][] = [];
      for (let pass = 1; pass <= repeat && !quotaMessage; pass++) {
        const label = repeat > 1 ? `Answering, pass ${pass} of ${repeat}:` : "Answering";
        const runs = await runAnswers(questions, retriever, generator, {
          delayMs,
          retryDelayMs: 20_000,
          retries: 2,
          takeDropped: drops.take,
          shouldStop: () => quotaMessage !== "",
          onProgress: (done, total, id) =>
            process.stdout.write(`\r${label} ${done}/${total} (${id})   `),
        });
        process.stdout.write("\n");
        // A pass cut short by the quota is left out, so every question counts the same times.
        if (runs.size < questions.length) break;
        passes.push(
          questions.map((q) => {
            const run = runs.get(q.id)!;
            return {
              ...scoreAnswer(q, run),
              doc: q.doc,
              answer: run.text,
              ...(run.discarded ? { hiddenAnswer: run.discarded } : {}),
            };
          }),
        );
      }
      if (quotaMessage) {
        console.error(
          `\nStopped: the daily request limit for ${chatModel} is used up. ${quotaMessage}`,
        );
        console.error(
          passes.length
            ? `Keeping the ${passes.length} complete pass(es); the cut-short pass is left out.`
            : "No pass was complete, so no answer scores are reported.",
        );
        if (values["update-baseline"]) {
          console.error("The baseline was not updated, because the run is incomplete.");
          values["update-baseline"] = false;
        }
      } else if (lastError && passes.length === 0) {
        console.error(`Last Gemini error: ${lastError.slice(0, 300)}`);
      }
      if (passes.length) {
        const all = passes.flat();
        result.answers = {
          repeat: passes.length,
          overall: answerScores(all),
          byDoc: scoreGroups(all, (o) => o.doc, answerScores),
          questions: combinePasses(passes).map(({ shown, runs, correctRuns }) => ({
            ...shown,
            runs,
            correctRuns,
          })),
        };
      }
    }

    const baseline = existsSync(BASELINE_FILE)
      ? (JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as EvalResult)
      : undefined;
    console.log(`\n${formatReport(result, values.doc ? undefined : baseline)}\n`);

    mkdirSync(RESULTS_DIR, { recursive: true });
    const latest = path.join(RESULTS_DIR, "latest.json");
    writeFileSync(latest, `${JSON.stringify(result, null, 2)}\n`);
    console.log(`Full results: ${path.relative(process.cwd(), latest)}`);
    console.log(`Embeddings: ${embedder.hits()} from cache, ${embedder.misses()} from the API`);

    if (values["update-baseline"]) {
      writeFileSync(BASELINE_FILE, `${JSON.stringify(result, null, 2)}\n`);
      console.log(`Saved as the baseline: ${path.relative(process.cwd(), BASELINE_FILE)}`);
    }
  } finally {
    embedder.save();
  }
}

/** The error and its causes, one per line, so the provider's own message is shown too. */
function describeError(err: unknown): string {
  const lines: string[] = [];
  for (let e: unknown = err, depth = 0; e && depth < 4; depth++) {
    const message = e instanceof Error ? e.message : String(e);
    lines.push(`${depth ? "  caused by: " : ""}${message.slice(0, 600)}`);
    e = e instanceof Error ? e.cause : undefined;
  }
  return lines.join("\n");
}

main().catch((err: unknown) => {
  console.error(describeError(err));
  console.error(
    "Embeddings made before the error are cached, so running again continues from there.",
  );
  process.exitCode = 1;
});
