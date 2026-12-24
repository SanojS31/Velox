import { Router, type Request } from "express";
import { z } from "zod";
import { CONVERSATION_TITLE_MAX, ERROR_CODES } from "@docmind/shared";
import type { Config } from "../../config.js";
import { AppError } from "../../lib/errors.js";
import { requireCsrf } from "../../middleware/csrf.js";
import { requireAuth } from "../../middleware/require-auth.js";
import { validateBody } from "../../middleware/validate.js";
import type { ConversationsService } from "./conversations.service.js";

interface Deps {
  config: Config;
  service: ConversationsService;
}

const listQuery = z.object({ documentId: z.string().min(1) });
const renameBody = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Title is required")
    .max(CONVERSATION_TITLE_MAX, `Title must be at most ${CONVERSATION_TITLE_MAX} characters`),
});

function userIdOf(req: Request): string {
  const id = req.auth?.userId;
  if (!id) throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, "Authentication required");
  return id;
}

/** Saved conversations. New ones are created by POST /chat when no conversationId is sent. */
export function createConversationsRouter({ config, service }: Deps): Router {
  const router = Router();
  router.use(requireAuth(config));
  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get("/", async (req, res) => {
    const query = listQuery.safeParse(req.query);
    if (!query.success) {
      throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, "documentId is required");
    }
    res.json({ conversations: await service.list(userIdOf(req), query.data.documentId) });
  });

  router.get("/:id", async (req, res) => {
    res.json(await service.get(userIdOf(req), String(req.params.id)));
  });

  router.patch("/:id", requireCsrf(), validateBody(renameBody), async (req, res) => {
    const { title } = req.body as z.infer<typeof renameBody>;
    res.json({ conversation: await service.rename(userIdOf(req), String(req.params.id), title) });
  });

  router.delete("/:id", requireCsrf(), async (req, res) => {
    await service.remove(userIdOf(req), String(req.params.id));
    res.status(204).end();
  });

  return router;
}
