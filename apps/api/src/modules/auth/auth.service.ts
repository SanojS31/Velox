import { randomUUID } from "node:crypto";
import { RefreshToken, User } from "@docmind/core";
import {
  ERROR_CODES,
  isObjectId,
  type LoginInput,
  type PublicUser,
  type RegisterInput,
} from "@docmind/shared";
import type { Config } from "../../config.js";
import { AppError } from "../../lib/errors.js";
import type { Logger } from "../../lib/logger.js";
import { hashPassword, verifyAgainstDummy, verifyPassword } from "./password.js";
import {
  generateCsrfToken,
  generateRefreshToken,
  hashRefreshToken,
  signAccessToken,
} from "./tokens.js";
import type { SessionTokens } from "./cookies.js";
import { toPublicUser, type UserLike } from "../profile/public-user.js";

export interface SessionContext {
  ip?: string;
  userAgent?: string;
}

export interface Session extends SessionTokens {
  user: PublicUser;
}

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === 11000;
}

const invalidRefresh = () =>
  new AppError(401, ERROR_CODES.INVALID_REFRESH_TOKEN, "Session expired. Please sign in again.");

export function createAuthService(config: Config, logger: Logger) {
  async function issueRefreshToken(userId: string, familyId: string, ctx: SessionContext) {
    const raw = generateRefreshToken();
    await RefreshToken.create({
      userId,
      tokenHash: hashRefreshToken(raw),
      familyId,
      expiresAt: new Date(Date.now() + config.refreshTtlSeconds * 1000),
      userAgent: ctx.userAgent?.slice(0, 256),
      ip: ctx.ip,
    });
    return raw;
  }

  async function buildSession(
    user: UserLike,
    familyId: string,
    ctx: SessionContext,
  ): Promise<Session> {
    const [accessToken, refreshToken] = await Promise.all([
      signAccessToken(config, user.id),
      issueRefreshToken(user.id, familyId, ctx),
    ]);
    return {
      user: toPublicUser(user, config.demoEmails),
      accessToken,
      refreshToken,
      csrfToken: generateCsrfToken(),
    };
  }

  async function revokeFamily(familyId: string): Promise<void> {
    await RefreshToken.updateMany(
      { familyId, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );
  }

  return {
    async register(input: RegisterInput, ctx: SessionContext): Promise<Session> {
      if (await User.exists({ email: input.email })) {
        throw new AppError(
          409,
          ERROR_CODES.EMAIL_TAKEN,
          "An account with this email already exists",
        );
      }
      const passwordHash = await hashPassword(input.password);
      try {
        const user = await User.create({
          email: input.email,
          passwordHash,
          name: input.name ?? null,
        });
        return await buildSession(user, randomUUID(), ctx);
      } catch (err) {
        // Two simultaneous sign-ups: the unique index decides the winner.
        if (isDuplicateKeyError(err)) {
          throw new AppError(
            409,
            ERROR_CODES.EMAIL_TAKEN,
            "An account with this email already exists",
          );
        }
        throw err;
      }
    },

    async login(input: LoginInput, ctx: SessionContext): Promise<Session> {
      const user = await User.findOne({ email: input.email });
      let valid = false;
      if (user) {
        valid = await verifyPassword(user.passwordHash, input.password);
      } else {
        await verifyAgainstDummy(input.password);
      }
      if (!user || !valid) {
        throw new AppError(401, ERROR_CODES.INVALID_CREDENTIALS, "Invalid email or password");
      }
      return buildSession(user, randomUUID(), ctx);
    },

    /**
     * Rotates the refresh token. The old token is revoked atomically, so two requests cannot both
     * succeed with the same token. Replaying a token that was already rotated is treated as theft and
     * revokes the whole login, unless it happens inside the short grace window (two browser tabs).
     */
    async refresh(rawToken: string, ctx: SessionContext): Promise<Session> {
      const now = new Date();
      const tokenHash = hashRefreshToken(rawToken);

      const current = await RefreshToken.findOneAndUpdate(
        { tokenHash, revokedAt: null, expiresAt: { $gt: now } },
        { $set: { revokedAt: now } },
      );

      if (!current) {
        const existing = await RefreshToken.findOne({ tokenHash });
        if (existing?.revokedAt) {
          const ageSeconds = (now.getTime() - existing.revokedAt.getTime()) / 1000;
          if (ageSeconds >= config.refreshReuseGraceSeconds) {
            await revokeFamily(existing.familyId);
            logger.warn(
              { userId: String(existing.userId), familyId: existing.familyId },
              "refresh token reuse detected; session family revoked",
            );
          }
        }
        throw invalidRefresh();
      }

      const user = await User.findById(current.userId);
      if (!user) {
        await revokeFamily(current.familyId);
        throw invalidRefresh();
      }
      return buildSession(user, current.familyId, ctx);
    },

    async logout(rawToken: string | undefined): Promise<void> {
      if (!rawToken) return;
      const token = await RefreshToken.findOne({ tokenHash: hashRefreshToken(rawToken) });
      if (token) await revokeFamily(token.familyId);
    },

    async getUser(userId: string): Promise<PublicUser> {
      const user = isObjectId(userId) ? await User.findById(userId) : null;
      if (!user) throw new AppError(401, ERROR_CODES.UNAUTHENTICATED, "Authentication required");
      return toPublicUser(user, config.demoEmails);
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
