export const API_PREFIX = "/api/v1";

export const COOKIE_ACCESS = "dm_at";
export const COOKIE_REFRESH = "dm_rt";
export const COOKIE_CSRF = "dm_csrf";
export const CSRF_HEADER = "x-csrf-token";

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

/** Longest display name a user can set. */
export const NAME_MAX_LENGTH = 60;
/** Largest profile picture accepted. The web app shrinks pictures to 256 px before upload. */
export const AVATAR_MAX_BYTES = 512 * 1024;
