import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RefreshToken, User } from "@docmind/core";
import {
  cookieHeader,
  getCookies,
  rawSetCookies,
  startTestInfra,
  type TestInfra,
} from "./helpers.js";

const PASSWORD = "correct horse battery";
const AUTH = "/api/v1/auth";

let infra: TestInfra;
let app: Express;
let strictApp: Express; // reuse of a rotated refresh token revokes the login immediately

beforeAll(async () => {
  infra = await startTestInfra();
  // The production per-IP limit would throttle the test suite itself, so raise it for these apps.
  const rateLimit = {
    authPerIp: { points: 100_000, durationSeconds: 900, blockSeconds: 0 },
    loginPerAccount: infra.config.rateLimit.loginPerAccount,
  };
  app = infra.makeApp("main", { rateLimit });
  strictApp = infra.makeApp("strict", { rateLimit, refreshReuseGraceSeconds: 0 });
});

afterAll(async () => {
  await infra.close();
});

async function signUp(target: Express, name: string) {
  const res = await request(target)
    .post(`${AUTH}/register`)
    .send({ email: `${name}@example.com`, password: PASSWORD });
  expect(res.status).toBe(201);
  return { res, cookies: getCookies(res), csrf: res.body.csrfToken as string };
}

function refresh(target: Express, cookies: Record<string, string>) {
  return request(target)
    .post(`${AUTH}/refresh`)
    .set("Cookie", cookieHeader(cookies))
    .set("x-csrf-token", cookies.dm_csrf ?? "");
}

describe("register", () => {
  it("creates a user, sets hardened cookies and never returns the password hash", async () => {
    const { res } = await signUp(app, "alice");

    expect(res.body.user).toMatchObject({ email: "alice@example.com" });
    expect(res.body.user).not.toHaveProperty("passwordHash");
    expect(typeof res.body.csrfToken).toBe("string");

    const cookies = rawSetCookies(res);
    const access = cookies.find((c) => c.startsWith("dm_at="));
    const refreshCookie = cookies.find((c) => c.startsWith("dm_rt="));
    const csrf = cookies.find((c) => c.startsWith("dm_csrf="));
    expect(access).toMatch(/HttpOnly/i);
    expect(access).toMatch(/SameSite=Lax/i);
    expect(refreshCookie).toMatch(/HttpOnly/i);
    expect(refreshCookie).toMatch(/Path=\/api\/v1\/auth/);
    expect(csrf).not.toMatch(/HttpOnly/i);

    const stored = await User.findOne({ email: "alice@example.com" });
    expect(stored?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(stored?.passwordHash).not.toContain(PASSWORD);
  });

  it("stores only a hash of the refresh token", async () => {
    const { cookies } = await signUp(app, "hashcheck");
    const stored = await RefreshToken.find({});
    expect(stored.some((t) => t.tokenHash === cookies.dm_rt)).toBe(false);
  });

  it("rejects a duplicate email regardless of case", async () => {
    await signUp(app, "dup");
    const res = await request(app)
      .post(`${AUTH}/register`)
      .send({ email: "DUP@Example.com", password: PASSWORD });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EMAIL_TAKEN");
  });

  it("accepts only one of two simultaneous sign-ups for the same email", async () => {
    const send = () =>
      request(app).post(`${AUTH}/register`).send({ email: "race@example.com", password: PASSWORD });
    const results = await Promise.all([send(), send()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await User.countDocuments({ email: "race@example.com" })).toBe(1);
  });

  it("returns field-level validation errors", async () => {
    const res = await request(app)
      .post(`${AUTH}/register`)
      .send({ email: "nope", password: "short" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    const paths = (res.body.error.details as { path: string }[]).map((d) => d.path).sort();
    expect(paths).toEqual(["email", "password"]);
  });

  it("returns INVALID_JSON for a malformed body", async () => {
    const res = await request(app)
      .post(`${AUTH}/register`)
      .set("Content-Type", "application/json")
      .send("{bad json");
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_JSON");
  });
});

describe("login", () => {
  it("signs in with the right password", async () => {
    await signUp(app, "carol");
    const res = await request(app)
      .post(`${AUTH}/login`)
      .send({ email: "carol@example.com", password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe("carol@example.com");
    expect(getCookies(res).dm_at).toBeTruthy();
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    await signUp(app, "dave");
    const wrong = await request(app)
      .post(`${AUTH}/login`)
      .send({ email: "dave@example.com", password: "wrong password here" });
    const unknown = await request(app)
      .post(`${AUTH}/login`)
      .send({ email: "nobody@example.com", password: "wrong password here" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.code).toBe("INVALID_CREDENTIALS");
    expect(unknown.body.error).toMatchObject({
      code: wrong.body.error.code,
      message: wrong.body.error.message,
    });
  });
});

describe("current user", () => {
  it("requires authentication", async () => {
    const res = await request(app).get(`${AUTH}/me`);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHENTICATED");
  });

  it("returns the signed-in user", async () => {
    const { cookies } = await signUp(app, "erin");
    const res = await request(app).get(`${AUTH}/me`).set("Cookie", `dm_at=${cookies.dm_at}`);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe("erin@example.com");
  });

  it("rejects a tampered access token", async () => {
    const { cookies } = await signUp(app, "frank");
    const res = await request(app).get(`${AUTH}/me`).set("Cookie", `dm_at=${cookies.dm_at}x`);
    expect(res.status).toBe(401);
  });
});

describe("refresh token rotation", () => {
  it("requires the csrf header", async () => {
    const { cookies } = await signUp(app, "grace");
    const res = await request(app).post(`${AUTH}/refresh`).set("Cookie", cookieHeader(cookies));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("CSRF_INVALID");
  });

  it("rejects a csrf header that does not match the cookie", async () => {
    const { cookies } = await signUp(app, "heidi");
    const res = await request(app)
      .post(`${AUTH}/refresh`)
      .set("Cookie", cookieHeader(cookies))
      .set("x-csrf-token", "something-else");
    expect(res.status).toBe(403);
  });

  it("issues a new token pair and invalidates the old refresh token", async () => {
    const { cookies } = await signUp(app, "ivan");
    const rotated = await refresh(app, cookies);
    expect(rotated.status).toBe(200);
    const next = getCookies(rotated);
    expect(next.dm_rt).toBeTruthy();
    expect(next.dm_rt).not.toBe(cookies.dm_rt);
    expect(next.dm_csrf).not.toBe(cookies.dm_csrf);

    const replay = await refresh(app, cookies);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe("INVALID_REFRESH_TOKEN");
  });

  it("revokes the whole login when a rotated token is replayed", async () => {
    const { cookies: first } = await signUp(strictApp, "judy");
    const rotated = await refresh(strictApp, first);
    expect(rotated.status).toBe(200);
    const second = getCookies(rotated);

    const replay = await refresh(strictApp, first); // an attacker (or bug) reuses the old token
    expect(replay.status).toBe(401);

    const legitimate = await refresh(strictApp, second); // the real client is signed out too
    expect(legitimate.status).toBe(401);
  });

  it("tolerates a near-simultaneous replay without signing the user out", async () => {
    const { cookies: first } = await signUp(app, "kate");
    const rotated = await refresh(app, first);
    const second = getCookies(rotated);

    const replay = await refresh(app, first); // e.g. a second browser tab, inside the grace window
    expect(replay.status).toBe(401);

    const stillValid = await refresh(app, second);
    expect(stillValid.status).toBe(200);
  });

  it("lets only one of two concurrent refreshes with the same token succeed", async () => {
    const { cookies } = await signUp(app, "leo");
    const results = await Promise.all([refresh(app, cookies), refresh(app, cookies)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
  });

  it("rejects an expired refresh token", async () => {
    const { cookies } = await signUp(app, "mallory");
    await RefreshToken.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await refresh(app, cookies);
    expect(res.status).toBe(401);
  });

  it("rejects a missing or made-up refresh token", async () => {
    const { cookies } = await signUp(app, "nina");
    const fake = { ...cookies, dm_rt: "totally-made-up-token" };
    expect((await refresh(app, fake)).status).toBe(401);
    const withoutRefresh = Object.fromEntries(
      Object.entries(cookies).filter(([name]) => name !== "dm_rt"),
    );
    expect((await refresh(app, withoutRefresh)).status).toBe(401);
  });
});

describe("logout", () => {
  it("revokes the login and clears the cookies", async () => {
    const { cookies } = await signUp(app, "oscar");
    const res = await request(app)
      .post(`${AUTH}/logout`)
      .set("Cookie", cookieHeader(cookies))
      .set("x-csrf-token", cookies.dm_csrf ?? "");
    expect(res.status).toBe(204);
    expect(rawSetCookies(res).some((c) => /^dm_rt=;/.test(c))).toBe(true);

    const after = await refresh(app, cookies);
    expect(after.status).toBe(401);
  });

  it("requires the csrf header", async () => {
    const { cookies } = await signUp(app, "peggy");
    const res = await request(app).post(`${AUTH}/logout`).set("Cookie", cookieHeader(cookies));
    expect(res.status).toBe(403);
  });
});

describe("rate limiting", () => {
  it("blocks repeated failed logins for one account but not for another", async () => {
    const limited = infra.makeApp("login-limit", {
      rateLimit: {
        authPerIp: { points: 1000, durationSeconds: 60, blockSeconds: 0 },
        loginPerAccount: { points: 3, durationSeconds: 60, blockSeconds: 60 },
      },
    });
    await signUp(limited, "quentin");
    const attempt = (email: string) =>
      request(limited).post(`${AUTH}/login`).send({ email, password: "wrong password here" });

    for (let i = 0; i < 3; i++) expect((await attempt("quentin@example.com")).status).toBe(401);
    const blocked = await attempt("quentin@example.com");
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("RATE_LIMITED");
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);

    expect((await attempt("someone-else@example.com")).status).toBe(401);
  });

  it("resets the counter after a successful login", async () => {
    const limited = infra.makeApp("login-reset", {
      rateLimit: {
        authPerIp: { points: 1000, durationSeconds: 60, blockSeconds: 0 },
        loginPerAccount: { points: 3, durationSeconds: 60, blockSeconds: 60 },
      },
    });
    await signUp(limited, "rita");
    const bad = () =>
      request(limited)
        .post(`${AUTH}/login`)
        .send({ email: "rita@example.com", password: "wrong password here" });
    const good = () =>
      request(limited)
        .post(`${AUTH}/login`)
        .send({ email: "rita@example.com", password: PASSWORD });

    await bad();
    await bad();
    expect((await good()).status).toBe(200);
    await bad();
    await bad();
    expect((await bad()).status).toBe(401); // counter restarted, so no lockout yet
  });

  it("limits total auth requests per IP", async () => {
    const limited = infra.makeApp("ip-limit", {
      rateLimit: {
        authPerIp: { points: 3, durationSeconds: 60, blockSeconds: 0 },
        loginPerAccount: { points: 1000, durationSeconds: 60, blockSeconds: 0 },
      },
    });
    const hit = () =>
      request(limited)
        .post(`${AUTH}/login`)
        .send({ email: "x@example.com", password: "wrong password here" });
    for (let i = 0; i < 3; i++) expect((await hit()).status).toBe(401);
    expect((await hit()).status).toBe(429);
  });
});

describe("browser protections and platform behaviour", () => {
  it("rejects unsafe requests from an unknown origin", async () => {
    const res = await request(app)
      .post(`${AUTH}/register`)
      .set("Origin", "https://evil.example")
      .send({ email: "evil@example.com", password: PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("ORIGIN_NOT_ALLOWED");
    expect(await User.countDocuments({ email: "evil@example.com" })).toBe(0);
  });

  it("accepts the configured web origin", async () => {
    const res = await request(app)
      .post(`${AUTH}/register`)
      .set("Origin", "http://localhost:3000")
      .send({ email: "good-origin@example.com", password: PASSWORD });
    expect(res.status).toBe(201);
  });

  it("answers CORS preflight only for the web origin", async () => {
    const allowed = await request(app)
      .options(`${AUTH}/login`)
      .set("Origin", "http://localhost:3000")
      .set("Access-Control-Request-Method", "POST");
    expect(allowed.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    expect(allowed.headers["access-control-allow-credentials"]).toBe("true");

    const denied = await request(app)
      .options(`${AUTH}/login`)
      .set("Origin", "https://evil.example")
      .set("Access-Control-Request-Method", "POST");
    expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("sets security headers, request ids and no-store on auth responses", async () => {
    const res = await request(app).get(`${AUTH}/me`);
    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-request-id"]).toBeTruthy();
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body.error.requestId).toBe(res.headers["x-request-id"]);
  });

  it("returns a JSON 404 for unknown routes", async () => {
    const res = await request(app).get("/api/v1/nope");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("reports liveness and readiness", async () => {
    expect((await request(app).get("/api/v1/health")).body).toMatchObject({ status: "ok" });
    const ready = await request(app).get("/api/v1/ready");
    expect(ready.status).toBe(200);
    expect(ready.body).toEqual({
      status: "ready",
      checks: { mongo: "ok", redis: "ok", storage: "ok" },
    });
  });
});
