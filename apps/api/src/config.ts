import { existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { legacyCollectionName, resolveDeprecatedEnv, vectorCollectionName } from "@docmind/core";
import type { WorkerConfig } from "@docmind/worker/config";

/** Loads the repository-level .env file if it exists. Variables already set in the environment win. */
export function loadRootEnv(): void {
  const file = path.resolve(import.meta.dirname, "../../../.env");
  if (existsSync(file)) process.loadEnvFile(file);
}

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),

  MONGO_URL: z.string().optional(),
  MONGO_ROOT_USER: z.string().optional(),
  MONGO_ROOT_PASSWORD: z.string().optional(),
  MONGO_HOST: z.string().default("127.0.0.1"),
  MONGO_PORT: z.coerce.number().int().default(27018),
  MONGO_DB: z.string().default("docmind"),

  REDIS_URL: z.string().optional(),
  REDIS_PASSWORD: z.string().optional(),
  REDIS_HOST: z.string().default("127.0.0.1"),
  REDIS_PORT: z.coerce.number().int().default(6379),

  S3_ENDPOINT: z.string().default("http://127.0.0.1:9000"),
  S3_REGION: z.string().default("us-east-1"),
  S3_BUCKET: z.string().default("docmind-raw"),
  S3_ACCESS_KEY: z.string().min(1, "is required"),
  S3_SECRET_KEY: z.string().min(8, "must be at least 8 characters"),

  MAX_UPLOAD_MB: z.coerce.number().positive().default(10),
  MAX_DOCS_PER_USER: z.coerce.number().int().positive().default(20),
  CHAT_RATE_PER_MINUTE: z.coerce.number().int().positive().default(15),

  JWT_ACCESS_SECRET: z.string().min(32, "must be at least 32 characters"),
  /** Shared demo accounts, comma-separated. Their profile cannot be changed. */
  DEMO_EMAILS: z.string().default("demo@velox.app"),
  COOKIE_SECURE: z.enum(["true", "false"]).optional(),

  GEMINI_API_KEY: z
    .string("is required (get a key from Google AI Studio)")
    .trim()
    .min(1, "is required (get a key from Google AI Studio)"),
  QDRANT_URL: z.string().default("http://127.0.0.1:6333"),
  QDRANT_API_KEY: z.string().optional(),
  QDRANT_COLLECTION_PREFIX: z.string().default("docmind"),
  GEMINI_EMBEDDING_MODEL: z.string().min(1).default("gemini-embedding-001"),
  GEMINI_EMBEDDING_DIMS: z.coerce.number().int().min(64).max(3072).default(768),
  GEMINI_CHAT_MODEL: z.string().default("gemini-3.5-flash-lite"),

  EMBED_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(16),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  QUEUE_PREFIX: z.string().optional(),
  MAX_PDF_PAGES: z.coerce.number().int().positive().default(200),
  MAX_TEXT_CHARS: z.coerce.number().int().positive().default(800_000),
  CHUNK_TARGET_TOKENS: z.coerce.number().int().min(100).default(800),
  CHUNK_OVERLAP_TOKENS: z.coerce.number().int().min(0).default(120),
  CHUNK_MIN_TOKENS: z.coerce.number().int().min(0).default(250),
  JANITOR_INTERVAL_MS: z.coerce.number().int().min(5000).default(60_000),
  JANITOR_STALE_AFTER_MS: z.coerce.number().int().min(30_000).default(600_000),
});

export interface RateRule {
  points: number;
  durationSeconds: number;
  blockSeconds: number;
}

export interface Config {
  /** Messages about deprecated variables, logged at start-up. */
  envWarnings: string[];
  env: "development" | "test" | "production";
  port: number;
  logLevel: string;
  webOrigins: string[];
  trustProxy: number;
  /** Lower-case emails of shared demo accounts, whose profile is read-only. */
  demoEmails: string[];
  mongoUrl: string;
  redisUrl: string;
  jwtAccessSecret: string;
  cookieSecure: boolean;
  accessTtlSeconds: number;
  refreshTtlSeconds: number;
  /** A refresh token reused within this window is rejected but does not revoke the whole login. */
  refreshReuseGraceSeconds: number;
  s3: { endpoint: string; region: string; bucket: string; accessKey: string; secretKey: string };
  uploads: { maxBytes: number; maxDocsPerUser: number };
  rateLimit: {
    authPerIp: RateRule;
    loginPerAccount: RateRule;
    uploadPerUser: RateRule;
    chatPerUser: RateRule;
  };
  gemini: {
    apiKey: string;
    embeddingModel: string;
    embeddingDimensions: number;
    chatModel: string;
  };
  qdrant: {
    url: string;
    apiKey?: string;
    collection: string;
    /** The dense-only collection from before hybrid search, read while the new one fills. */
    legacyCollection: string;
  };
  worker: {
    concurrency: number;
    queuePrefix?: string;
    limits: { maxPdfPages: number; maxTextChars: number; maxDocxXmlBytes: number };
    chunk: { targetTokens: number; overlapTokens: number; minTokens: number };
    embeddingBatchSize: number;
    janitor: { intervalMs: number; staleAfterMs: number };
  };
}

export function buildConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const resolved = resolveDeprecatedEnv(env);
  const parsed = envSchema.safeParse(resolved.env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map(
      (i) => `  - ${i.path.join(".") || "(env)"}: ${i.message}`,
    );
    throw new Error(`Invalid environment configuration:\n${lines.join("\n")}`);
  }
  const e = parsed.data;

  const mongoUrl =
    e.MONGO_URL ??
    (e.MONGO_ROOT_USER && e.MONGO_ROOT_PASSWORD
      ? `mongodb://${encodeURIComponent(e.MONGO_ROOT_USER)}:${encodeURIComponent(e.MONGO_ROOT_PASSWORD)}@${e.MONGO_HOST}:${e.MONGO_PORT}/${e.MONGO_DB}?authSource=admin`
      : `mongodb://${e.MONGO_HOST}:${e.MONGO_PORT}/${e.MONGO_DB}`);

  const redisUrl =
    e.REDIS_URL ??
    (e.REDIS_PASSWORD
      ? `redis://:${encodeURIComponent(e.REDIS_PASSWORD)}@${e.REDIS_HOST}:${e.REDIS_PORT}`
      : `redis://${e.REDIS_HOST}:${e.REDIS_PORT}`);

  return {
    envWarnings: resolved.warnings,
    env: e.NODE_ENV,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    webOrigins: e.WEB_ORIGIN.split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    trustProxy: e.TRUST_PROXY,
    demoEmails: e.DEMO_EMAILS.split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    mongoUrl,
    redisUrl,
    jwtAccessSecret: e.JWT_ACCESS_SECRET,
    cookieSecure: e.COOKIE_SECURE ? e.COOKIE_SECURE === "true" : e.NODE_ENV === "production",
    accessTtlSeconds: 15 * 60,
    refreshTtlSeconds: 7 * 24 * 60 * 60,
    refreshReuseGraceSeconds: 10,
    s3: {
      endpoint: e.S3_ENDPOINT,
      region: e.S3_REGION,
      bucket: e.S3_BUCKET,
      accessKey: e.S3_ACCESS_KEY,
      secretKey: e.S3_SECRET_KEY,
    },
    uploads: {
      maxBytes: Math.floor(e.MAX_UPLOAD_MB * 1024 * 1024),
      maxDocsPerUser: e.MAX_DOCS_PER_USER,
    },
    rateLimit: {
      authPerIp: { points: 30, durationSeconds: 15 * 60, blockSeconds: 0 },
      loginPerAccount: { points: 8, durationSeconds: 15 * 60, blockSeconds: 15 * 60 },
      uploadPerUser: { points: 20, durationSeconds: 60 * 60, blockSeconds: 0 },
      chatPerUser: { points: e.CHAT_RATE_PER_MINUTE, durationSeconds: 60, blockSeconds: 0 },
    },
    gemini: {
      apiKey: e.GEMINI_API_KEY,
      embeddingModel: e.GEMINI_EMBEDDING_MODEL,
      embeddingDimensions: e.GEMINI_EMBEDDING_DIMS,
      chatModel: e.GEMINI_CHAT_MODEL,
    },
    qdrant: {
      url: e.QDRANT_URL,
      apiKey: e.QDRANT_API_KEY,
      collection: vectorCollectionName(
        e.QDRANT_COLLECTION_PREFIX,
        e.GEMINI_EMBEDDING_MODEL,
        e.GEMINI_EMBEDDING_DIMS,
      ),
      legacyCollection: legacyCollectionName(
        e.QDRANT_COLLECTION_PREFIX,
        e.GEMINI_EMBEDDING_MODEL,
        e.GEMINI_EMBEDDING_DIMS,
      ),
    },
    worker: {
      concurrency: e.WORKER_CONCURRENCY,
      queuePrefix: e.QUEUE_PREFIX || undefined,
      limits: {
        maxPdfPages: e.MAX_PDF_PAGES,
        maxTextChars: e.MAX_TEXT_CHARS,
        maxDocxXmlBytes: 40 * 1024 * 1024,
      },
      chunk: {
        targetTokens: e.CHUNK_TARGET_TOKENS,
        overlapTokens: e.CHUNK_OVERLAP_TOKENS,
        minTokens: e.CHUNK_MIN_TOKENS,
      },
      embeddingBatchSize: e.EMBED_BATCH_SIZE,
      janitor: {
        intervalMs: e.JANITOR_INTERVAL_MS,
        staleAfterMs: e.JANITOR_STALE_AFTER_MS,
      },
    },
  };
}

/** The embedded worker runs on the API's own settings, so the two cannot disagree. */
export function toWorkerConfig(config: Config): WorkerConfig {
  return {
    envWarnings: config.envWarnings,
    env: config.env,
    logLevel: config.logLevel,
    mongoUrl: config.mongoUrl,
    redisUrl: config.redisUrl,
    queuePrefix: config.worker.queuePrefix,
    concurrency: config.worker.concurrency,
    s3: config.s3,
    limits: config.worker.limits,
    chunk: config.worker.chunk,
    embedding: {
      apiKey: config.gemini.apiKey,
      model: config.gemini.embeddingModel,
      dimensions: config.gemini.embeddingDimensions,
      batchSize: config.worker.embeddingBatchSize,
    },
    qdrant: {
      url: config.qdrant.url,
      apiKey: config.qdrant.apiKey ?? "",
      collection: config.qdrant.collection,
    },
    janitor: config.worker.janitor,
  };
}
