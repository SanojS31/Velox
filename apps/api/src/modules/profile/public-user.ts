import { API_PREFIX, type PublicUser } from "@docmind/shared";

export interface UserLike {
  id: string;
  email: string;
  name?: string | null;
  avatarKey?: string | null;
  avatarUpdatedAt?: Date | null;
  createdAt: Date;
}

export function isDemoUser(email: string, demoEmails: readonly string[]): boolean {
  return demoEmails.includes(email.toLowerCase());
}

/** The user as the API returns it. Never includes the password hash or the storage key. */
export function toPublicUser(user: UserLike, demoEmails: readonly string[]): PublicUser {
  const hasAvatar = Boolean(user.avatarKey && user.avatarUpdatedAt);
  return {
    id: user.id,
    email: user.email,
    name: user.name || null,
    // The version in the query string lets the browser cache each picture until it changes.
    avatarUrl: hasAvatar
      ? `${API_PREFIX}/profile/avatar?v=${user.avatarUpdatedAt!.getTime()}`
      : null,
    isDemo: isDemoUser(user.email, demoEmails),
    createdAt: user.createdAt.toISOString(),
  };
}
