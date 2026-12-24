import cookieParser from "cookie-parser";
import cors from "cors";
import express, { Router, type Express } from "express";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import {
  createGeminiEmbedder,
  createGenerator,
  createQuestionRewriter,
  createRetriever,
  type Generator,
  type Retriever,
} from "@docmind/ai-rag";
import {
  Document,
  DocumentChunk,
  type CleanupQueue,
  type IngestionQueue,
  type RedisClient,
  type Storage,
  type LegacySearch,
  type VectorStore,
} from "@docmind/core";
import { API_PREFIX, CSRF_HEADER } from "@docmind/shared";
import type { Config } from "./config.js";
import type { Logger } from "./lib/logger.js";
import { errorHandler, notFound } from "./middleware/error-handler.js";
import { originCheck } from "./middleware/origin-check.js";
import { createLimiters, type Limiters } from "./middleware/rate-limit.js";
import { requestId } from "./middleware/request-id.js";
import { createAuthRouter } from "./modules/auth/auth.routes.js";
import { createAuthService } from "./modules/auth/auth.service.js";
import { createChatRouter } from "./modules/chat/chat.routes.js";
import { createConversationsRouter } from "./modules/conversations/conversations.routes.js";
import { createConversationsService } from "./modules/conversations/conversations.service.js";
import { createDocumentsRouter } from "./modules/documents/documents.routes.js";
import { createDocumentsService } from "./modules/documents/documents.service.js";
import { createHealthRouter } from "./modules/health/health.routes.js";
import { createProfileRouter } from "./modules/profile/profile.routes.js";
import { createProfileService } from "./modules/profile/profile.service.js";

export interface AppDeps {
  config: Config;
  logger: Logger;
  redis: RedisClient;
  storage: Storage;
  queue: IngestionQueue;
  cleanupQueue: CleanupQueue;
  vectors?: VectorStore;
  /** Searched only when `vectors` has nothing for a document, while the backfill runs. */
  legacy?: LegacySearch;
  retriever?: Retriever;
  generator?: Generator;
  limiters?: Limiters;
}

export function createApp({
  config,
  logger,
  redis,
  storage,
  queue,
  cleanupQueue,
  vectors,
  legacy,
  retriever,
  generator,
  limiters,
}: AppDeps): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy);

  app.use(requestId());
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).requestId,
      autoLogging: { ignore: (req) => req.url?.endsWith("/health") ?? false },
    }),
  );
  app.use(helmet());
  app.use(
    cors({
      origin: config.webOrigins,
      credentials: true,
      allowedHeaders: ["content-type", CSRF_HEADER, "x-request-id"],
      exposedHeaders: ["x-request-id", "retry-after"],
    }),
  );
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());
  app.use(originCheck(config.webOrigins));

  const allLimiters = limiters ?? createLimiters(redis, config);
  const api = Router();
  api.use(createHealthRouter({ redis, storage }));
  api.use(
    "/auth",
    createAuthRouter({
      config,
      service: createAuthService(config, logger),
      limiters: allLimiters,
    }),
  );
  api.use(
    "/profile",
    createProfileRouter({
      config,
      service: createProfileService({ config, storage, logger }),
      limiters: allLimiters,
    }),
  );
  api.use(
    "/documents",
    createDocumentsRouter({
      config,
      service: createDocumentsService({ config, storage, queue, cleanupQueue, logger }),
      limiters: allLimiters,
    }),
  );

  api.use(
    "/conversations",
    createConversationsRouter({ config, service: createConversationsService() }),
  );

  if (vectors || retriever) {
    const embedder = retriever
      ? undefined
      : createGeminiEmbedder({
          apiKey: config.gemini.apiKey,
          model: config.gemini.embeddingModel,
          dimensions: config.gemini.embeddingDimensions,
        });
    const chatRetriever =
      retriever ??
      createRetriever({
        embedder: embedder!,
        async search(vector, opts) {
          const hits = await vectors!.search(vector, opts);
          // A document indexed before hybrid search may not be in the new collection yet.
          return hits.length || !legacy ? hits : legacy.search(vector, opts);
        },
        searchSparse: (vector, opts) => vectors!.searchSparse(vector, opts),
        async getActiveVersion(documentId) {
          const doc = await Document.findById(documentId).lean();
          return (doc?.activeIngestionVersion as number | undefined) ?? null;
        },
        async getChunks(documentId, ingestionVersion, chunkIndexes) {
          const chunks = await DocumentChunk.find({
            documentId,
            ingestionVersion,
            chunkIndex: { $in: chunkIndexes },
          }).lean();
          return chunks.map((c) => ({
            _id: String(c._id),
            chunkIndex: c.chunkIndex as number,
            text: c.text as string,
            sectionTitle: c.sectionTitle as string | null,
            pageStart: c.pageStart as number | null,
            pageEnd: c.pageEnd as number | null,
            pageSpans: c.pageSpans,
          }));
        },
      });
    const chatGenerator =
      generator ??
      createGenerator({
        apiKey: config.gemini.apiKey,
        model: config.gemini.chatModel,
        onDroppedQuote: (dropped) =>
          logger.debug(dropped, "dropped a quote that is not in its source"),
        onLeftoverMarker: (leftover) =>
          logger.debug(leftover, "removed broken citation syntax from an answer"),
      });

    // Follow-up questions are rewritten by the model, except in tests that bring a fake generator.
    const rewriter = generator
      ? undefined
      : createQuestionRewriter({
          apiKey: config.gemini.apiKey,
          model: config.gemini.chatModel,
          onError: (err) => logger.warn({ err }, "question rewrite failed; using it as typed"),
        });

    api.use(
      "/chat",
      createChatRouter({
        config,
        limiters: allLimiters,
        retriever: chatRetriever,
        generator: chatGenerator,
        rewriter,
        logger,
      }),
    );
  }
  app.use(API_PREFIX, api);

  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}
