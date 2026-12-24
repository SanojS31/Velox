import { createGeminiEmbedder } from "@docmind/ai-rag";
import {
  connectMongo,
  createRedis,
  createStorage,
  createLegacySearch,
  createVectorStore,
  disconnectMongo,
} from "@docmind/core";
import { createBackfill } from "@docmind/worker/backfill";
import { createCleanupWorker, createIngestionWorker } from "@docmind/worker/worker";
import { createJanitor } from "@docmind/worker/janitor";
import { createApp } from "./app.js";
import { buildConfig, loadRootEnv, toWorkerConfig } from "./config.js";
import { createLogger } from "./lib/logger.js";
import { createQueues } from "./lib/queues.js";

async function main(): Promise<void> {
  loadRootEnv();
  const config = buildConfig();
  const logger = createLogger(config);
  for (const warning of config.envWarnings) logger.warn(warning);

  await connectMongo(config.mongoUrl);
  const redis = createRedis(config.redisUrl);
  redis.on("error", (err: Error) => logger.error({ err }, "redis error"));

  const storage = createStorage({
    endpoint: config.s3.endpoint,
    region: config.s3.region,
    bucket: config.s3.bucket,
    accessKey: config.s3.accessKey,
    secretKey: config.s3.secretKey,
  });
  await storage.ensureBucket();
  const { queue, cleanupQueue } = createQueues(config);
  const vectors = createVectorStore({
    url: config.qdrant.url,
    apiKey: config.qdrant.apiKey ?? "",
    collection: config.qdrant.collection,
    dimensions: config.gemini.embeddingDimensions,
  });

  // --- Embedded worker ---
  await vectors.ensureCollection();
  const workerConfig = toWorkerConfig(config);
  const embedder = createGeminiEmbedder({
    apiKey: config.gemini.apiKey,
    model: config.gemini.embeddingModel,
    dimensions: config.gemini.embeddingDimensions,
    batchSize: config.worker.embeddingBatchSize,
  });
  const ingestionWorker = createIngestionWorker({
    config: workerConfig,
    storage,
    logger,
    embedder,
    vectors,
  });
  const cleanupWorker = createCleanupWorker({ config: workerConfig, storage, logger, vectors });
  const janitor = createJanitor({
    queue,
    logger,
    staleAfterMs: config.worker.janitor.staleAfterMs,
  });
  const janitorInterval = setInterval(() => void janitor(), config.worker.janitor.intervalMs);
  // Documents indexed before hybrid search are copied into the new collection in the background;
  // until then their questions are answered from the old one (see app.ts).
  void createBackfill({
    vectors,
    embedder,
    logger,
    batchSize: config.worker.embeddingBatchSize,
  })().catch((err: unknown) => logger.error({ err }, "backfill could not run"));
  logger.info(
    { concurrency: config.worker.concurrency, model: config.gemini.embeddingModel },
    "embedded worker started",
  );

  const legacy = createLegacySearch({
    url: config.qdrant.url,
    apiKey: config.qdrant.apiKey ?? "",
    collection: config.qdrant.legacyCollection,
  });
  const app = createApp({ config, logger, redis, storage, queue, cleanupQueue, vectors, legacy });
  const server = app.listen(config.port, () => {
    logger.info({ port: config.port, env: config.env }, "api listening");
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, "shutting down");
    clearInterval(janitorInterval);
    server.close(() => {
      void Promise.allSettled([
        ingestionWorker.close(),
        cleanupWorker.close(),
        disconnectMongo(),
        redis.quit(),
        queue.close(),
        cleanupQueue.close(),
      ]).then(() => {
        storage.destroy();
        process.exit(0);
      });
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
