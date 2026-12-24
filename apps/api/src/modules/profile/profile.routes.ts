import { pipeline } from "node:stream/promises";
import { Router, type Request } from "express";
import {
  AVATAR_MAX_BYTES,
  ERROR_CODES,
  updateProfileSchema,
  type UpdateProfileInput,
} from "@docmind/shared";
import type { Config } from "../../config.js";
import { AppError } from "../../lib/errors.js";
import { requireCsrf } from "../../middleware/csrf.js";
import { consumeOrThrow, type Limiters } from "../../middleware/rate-limit.js";
import { requireAuth } from "../../middleware/require-auth.js";
import { validateBody } from "../../middleware/validate.js";
import { readUpload } from "../documents/upload.js";
import type { ProfileService } from "./profile.service.js";

interface Deps {
  config: Config;
  service: ProfileService;
  limiters: Limiters;
}

function userIdOf(req: Request): string {
  const id = req.auth?.userId;
  if (!id) throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, "Authentication required");
  return id;
}

/** The signed-in user's own profile: name and picture. */
export function createProfileRouter({ config, service, limiters }: Deps): Router {
  const router = Router();
  router.use(requireAuth(config));

  router.get("/", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ user: await service.get(userIdOf(req)) });
  });

  router.patch("/", requireCsrf(), validateBody(updateProfileSchema), async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const user = await service.update(userIdOf(req), req.body as UpdateProfileInput);
    res.json({ user });
  });

  router.put("/avatar", requireCsrf(), async (req, res) => {
    const userId = userIdOf(req);
    await consumeOrThrow(limiters.uploadPerUser, userId);
    const file = await readUpload(req, AVATAR_MAX_BYTES);
    res.setHeader("Cache-Control", "no-store");
    res.json({ user: await service.setAvatar(userId, file.data) });
  });

  router.delete("/avatar", requireCsrf(), async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ user: await service.removeAvatar(userIdOf(req)) });
  });

  router.get("/avatar", async (req, res) => {
    const file = await service.openAvatar(userIdOf(req));
    res.setHeader("Content-Type", file.contentType);
    // The URL changes with every new picture (?v=...), so each version can be cached for long.
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    if (file.contentLength !== null) res.setHeader("Content-Length", String(file.contentLength));
    await pipeline(file.body, res);
  });

  return router;
}
