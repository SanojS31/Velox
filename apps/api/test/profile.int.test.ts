import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { User } from "@docmind/core";
import { cookieHeader, getCookies, startTestInfra, type TestInfra } from "./helpers.js";

const PASSWORD = "correct horse battery";
const PROFILE = "/api/v1/profile";
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

let infra: TestInfra;
let app: Express;
let counter = 0;

interface Session {
  cookies: Record<string, string>;
  csrf: string;
  userId: string;
}

async function signUp(email = `user${counter++}-${Date.now()}@example.com`, name?: string) {
  const res = await request(app)
    .post("/api/v1/auth/register")
    .send({ email, password: PASSWORD, ...(name ? { name } : {}) });
  expect(res.status).toBe(201);
  return {
    cookies: getCookies(res),
    csrf: res.body.csrfToken as string,
    userId: res.body.user.id as string,
    user: res.body.user,
  };
}

const authed = (req: request.Test, s: Session) =>
  req.set("Cookie", cookieHeader(s.cookies)).set("x-csrf-token", s.csrf);

beforeAll(async () => {
  infra = await startTestInfra();
  const rateLimit = {
    authPerIp: { points: 100_000, durationSeconds: 900, blockSeconds: 0 },
    loginPerAccount: infra.config.rateLimit.loginPerAccount,
    uploadPerUser: { points: 100_000, durationSeconds: 900, blockSeconds: 0 },
  };
  app = infra.makeApp("profile", { rateLimit, demoEmails: ["demo@example.com"] });
});

afterAll(async () => {
  const users = await User.find({ avatarKey: { $ne: null } });
  await Promise.allSettled(users.map((u) => infra.storage.delete(u.avatarKey!)));
  await infra.close();
});

describe("profile", () => {
  it("stores the name given at sign-up and returns the public fields only", async () => {
    const s = await signUp(undefined, "  Alice  ");
    expect(s.user).toMatchObject({ name: "Alice", avatarUrl: null, isDemo: false });
    const res = await authed(request(app).get(PROFILE), s);
    expect(res.status).toBe(200);
    expect(res.body.user.name).toBe("Alice");
    expect(res.body.user).not.toHaveProperty("passwordHash");
    expect(res.body.user).not.toHaveProperty("avatarKey");
  });

  it("requires authentication and the csrf header", async () => {
    expect((await request(app).get(PROFILE)).status).toBe(401);
    const s = await signUp();
    const res = await request(app)
      .patch(PROFILE)
      .set("Cookie", cookieHeader(s.cookies))
      .send({ name: "Bob" });
    expect(res.status).toBe(403);
  });

  it("updates the name and validates it", async () => {
    const s = await signUp();
    const ok = await authed(request(app).patch(PROFILE), s).send({ name: " Bob " });
    expect(ok.status).toBe(200);
    expect(ok.body.user.name).toBe("Bob");
    const bad = await authed(request(app).patch(PROFILE), s).send({ name: "" });
    expect(bad.status).toBe(400);
  });

  it("uploads, serves, replaces and removes a picture", async () => {
    const s = await signUp();
    const up = await authed(request(app).put(`${PROFILE}/avatar`), s).attach("file", png, {
      filename: "me.png",
      contentType: "image/png",
    });
    expect(up.status).toBe(200);
    expect(up.body.user.avatarUrl).toMatch(/^\/api\/v1\/profile\/avatar\?v=\d+$/);
    const first = (await User.findById(s.userId))!.avatarKey!;
    expect(first).toMatch(new RegExp(`^avatars/${s.userId}/.+\\.png$`));

    const img = await authed(request(app).get(`${PROFILE}/avatar`), s);
    expect(img.status).toBe(200);
    expect(img.headers["content-type"]).toBe("image/png");
    expect(Buffer.from(img.body as Buffer).equals(png)).toBe(true);

    await authed(request(app).put(`${PROFILE}/avatar`), s).attach("file", png, "again.png");
    const second = (await User.findById(s.userId))!.avatarKey!;
    expect(second).not.toBe(first);
    await expect(infra.storage.get(first)).rejects.toThrow();

    const del = await authed(request(app).delete(`${PROFILE}/avatar`), s);
    expect(del.status).toBe(200);
    expect(del.body.user.avatarUrl).toBeNull();
    expect((await authed(request(app).get(`${PROFILE}/avatar`), s)).status).toBe(404);
  });

  it("rejects files that are not PNG, JPEG or WebP, whatever their name says", async () => {
    const s = await signUp();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
    const res = await authed(request(app).put(`${PROFILE}/avatar`), s).attach("file", svg, {
      filename: "fake.png",
      contentType: "image/png",
    });
    expect(res.status).toBe(415);
  });

  it("keeps the demo account's profile read-only", async () => {
    const s = await signUp("demo@example.com");
    expect(s.user.isDemo).toBe(true);
    const rename = await authed(request(app).patch(PROFILE), s).send({ name: "Hacked" });
    expect(rename.status).toBe(403);
    expect(rename.body.error.code).toBe("DEMO_LOCKED");
    const pic = await authed(request(app).put(`${PROFILE}/avatar`), s).attach("file", png, "a.png");
    expect(pic.status).toBe(403);
  });
});
