import { createGeminiEmbedder } from "@docmind/ai-rag";
import {
  connectMongo,
  createIngestionQueue,
  createStorage,
  createVectorStore,
  disconnectMongo,
} from "@docmind/core";
import { buildWorkerConfig, loadRootEnv } from "./config.js";
import { createJanitor } from "./janitor.js";
import { createLogger } from "./logger.js";
import { createBackfill } from "./backfill.js";
import { createCleanupWorker, createIngestionWorker } from "./worker.js";

async function main(): Promise<void> {
  loadRootEnv();
  const config = buildWorkerConfig();
  const logger = createLogger(config);
  for (const warning of config.envWarnings) logger.warn(warning);

  const { apiKey, model, dimensions, batchSize } = config.embedding;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not set. Add it to .env (get a key from Google AI Studio).");
  }

  await connectMongo(config.mongoUrl);
  const storage = createStorage(config.s3);
  await storage.ensureBucket();

  // Fail at start-up, not on the first document, if the vector database is unreachable or misconfigured.
  const vectors = createVectorStore({
    url: config.qdrant.url,
    apiKey: config.qdrant.apiKey,
    collection: config.qdrant.collection,
    dimensions,
  });
  await vectors.ensureCollection();
  const embedder = createGeminiEmbedder({ apiKey, model, dimensions, batchSize });

  const worker = createIngestionWorker({ config, storage, logger, embedder, vectors });
  const cleanupWorker = createCleanupWorker({ config, storage, logger, vectors });

  const ingestionQueue = createIngestionQueue(config.redisUrl, { prefix: config.queuePrefix });
  const janitor = createJanitor({
    queue: ingestionQueue,
    logger,
    staleAfterMs: config.janitor.staleAfterMs,
  });
  const janitorInterval = setInterval(() => void janitor(), config.janitor.intervalMs);
  void createBackfill({ vectors, embedder, logger, batchSize })().catch((err: unknown) =>
    logger.error({ err }, "backfill could not run"),
  );

  logger.info(
    { concurrency: config.concurrency, model, dimensions, collection: vectors.collection },
    "worker started",
  );

  const shutdown = (signal: string) => {
    logger.info({ signal }, "shutting down");
    clearInterval(janitorInterval);
    void Promise.allSettled([worker.close(), cleanupWorker.close(), ingestionQueue.close()])
      .then(() => Promise.allSettled([disconnectMongo()]))
      .then(() => {
        storage.destroy();
        process.exit(0);
      });
    setTimeout(() => process.exit(1), 30_000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
