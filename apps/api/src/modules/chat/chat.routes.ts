import { Router, type Request } from "express";
import { z } from "zod";
import { ERROR_CODES, isObjectId, type ChatEvent } from "@docmind/shared";
import type { Config } from "../../config.js";
import { AppError } from "../../lib/errors.js";
import { requireCsrf } from "../../middleware/csrf.js";
import { consumeOrThrow, type Limiters } from "../../middleware/rate-limit.js";
import { requireAuth } from "../../middleware/require-auth.js";
import type { ChatDeps } from "./chat.service.js";
import { createChatService } from "./chat.service.js";

const chatBodySchema = z.object({
  documentId: z.string().min(1),
  question: z.string().trim().min(1).max(2000),
  conversationId: z.string().min(1).optional(),
});

function userIdOf(req: Request): string {
  const id = req.auth?.userId;
  if (!id) throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, "Authentication required");
  return id;
}

interface Deps extends ChatDeps {
  config: Config;
  limiters: Limiters;
}

export function createChatRouter({ config, limiters, ...chatDeps }: Deps): Router {
  const router = Router();
  router.use(requireAuth(config));

  const chatService = createChatService(chatDeps);

  router.post("/", requireCsrf(), async (req, res) => {
    const userId = userIdOf(req);
    await consumeOrThrow(limiters.chatPerUser, userId);

    const parsed = chatBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: "Invalid request",
          details: parsed.error.issues.map((i) => ({
            path: i.path.join("."),
            message: i.message,
          })),
        },
      });
      return;
    }

    const { documentId, question, conversationId } = parsed.data;
    if (!isObjectId(documentId) || (conversationId && !isObjectId(conversationId))) {
      res.status(400).json({
        error: {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: conversationId ? "Invalid conversation ID" : "Invalid document ID",
        },
      });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const send = (event: ChatEvent) =>
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);

    try {
      const events = chatService.ask({ userId, documentId, question, conversationId });
      for await (const event of events) send(event);
    } catch (err) {
      chatDeps.logger.error({ err, documentId }, "chat stream error");
      send({ type: "error", message: "Internal error" });
      send({ type: "done", citations: [] });
    } finally {
      res.end();
    }
  });

  return router;
}
