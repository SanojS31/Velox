import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { User, type Storage } from "@docmind/core";
import { ERROR_CODES, isObjectId, type PublicUser, type UpdateProfileInput } from "@docmind/shared";
import type { Config } from "../../config.js";
import { AppError } from "../../lib/errors.js";
import type { Logger } from "../../lib/logger.js";
import { detectImageType } from "./avatar.js";
import { isDemoUser, toPublicUser } from "./public-user.js";

interface Deps {
  config: Config;
  storage: Storage;
  logger: Logger;
}

const unauthenticated = () =>
  new AppError(401, ERROR_CODES.UNAUTHENTICATED, "Authentication required");

export function createProfileService({ config, storage, logger }: Deps) {
  async function findUser(userId: string) {
    const user = isObjectId(userId) ? await User.findById(userId) : null;
    if (!user) throw unauthenticated();
    return user;
  }

  async function findEditableUser(userId: string) {
    const user = await findUser(userId);
    if (isDemoUser(user.email, config.demoEmails)) {
      throw new AppError(
        403,
        ERROR_CODES.DEMO_LOCKED,
        "Profile changes are turned off for the shared demo account",
      );
    }
    return user;
  }

  /** Deleting an old picture is best effort: a leftover object costs little, a failed save costs more. */
  async function deleteQuietly(key: string | null | undefined) {
    if (!key) return;
    try {
      await storage.delete(key);
    } catch (err) {
      logger.warn({ err, key }, "could not delete an old profile picture");
    }
  }

  return {
    async get(userId: string): Promise<PublicUser> {
      return toPublicUser(await findUser(userId), config.demoEmails);
    },

    async update(userId: string, input: UpdateProfileInput): Promise<PublicUser> {
      const user = await findEditableUser(userId);
      user.name = input.name;
      await user.save();
      return toPublicUser(user, config.demoEmails);
    },

    async setAvatar(userId: string, data: Buffer): Promise<PublicUser> {
      const user = await findEditableUser(userId);
      const type = detectImageType(data);
      if (!type) {
        throw new AppError(
          415,
          ERROR_CODES.UNSUPPORTED_FILE_TYPE,
          "Use a PNG, JPEG or WebP picture",
        );
      }
      const key = `avatars/${user.id}/${randomUUID()}.${type.ext}`;
      try {
        await storage.put(key, data, type.mime);
      } catch (err) {
        logger.error({ err }, "profile picture upload failed");
        throw new AppError(503, ERROR_CODES.STORAGE_UNAVAILABLE, "Could not save the picture");
      }
      const previous = user.avatarKey;
      user.avatarKey = key;
      user.avatarUpdatedAt = new Date();
      await user.save();
      await deleteQuietly(previous);
      return toPublicUser(user, config.demoEmails);
    },

    async removeAvatar(userId: string): Promise<PublicUser> {
      const user = await findEditableUser(userId);
      const previous = user.avatarKey;
      user.avatarKey = null;
      user.avatarUpdatedAt = null;
      await user.save();
      await deleteQuietly(previous);
      return toPublicUser(user, config.demoEmails);
    },

    async openAvatar(
      userId: string,
    ): Promise<{ body: Readable; contentType: string; contentLength: number | null }> {
      const user = await findUser(userId);
      const notFound = () => new AppError(404, ERROR_CODES.NOT_FOUND, "No profile picture");
      if (!user.avatarKey) throw notFound();
      const ext = user.avatarKey.split(".").pop();
      const contentType =
        ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
      try {
        const file = await storage.stream(user.avatarKey);
        return { ...file, contentType };
      } catch (err) {
        logger.warn({ err }, "profile picture missing from storage");
        throw notFound();
      }
    },
  };
}

export type ProfileService = ReturnType<typeof createProfileService>;
