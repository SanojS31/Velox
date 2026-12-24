import { describe, expect, it } from "vitest";
import { nameSchema, registerSchema, updateProfileSchema } from "@docmind/shared";
import { detectImageType } from "../src/modules/profile/avatar.js";
import { isDemoUser, toPublicUser } from "../src/modules/profile/public-user.js";

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]);

describe("detectImageType", () => {
  it("recognises PNG, JPEG and WebP by their bytes", () => {
    expect(detectImageType(png)).toEqual({ mime: "image/png", ext: "png" });
    expect(detectImageType(jpeg)).toEqual({ mime: "image/jpeg", ext: "jpg" });
    expect(detectImageType(webp)).toEqual({ mime: "image/webp", ext: "webp" });
  });

  it("rejects SVG, HTML, GIF and empty files", () => {
    expect(detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(detectImageType(Buffer.from("<html><script>alert(1)</script>"))).toBeNull();
    expect(detectImageType(Buffer.from("GIF89a"))).toBeNull();
    expect(detectImageType(Buffer.alloc(0))).toBeNull();
  });
});

describe("toPublicUser", () => {
  const base = {
    id: "u1",
    email: "Demo@Velox.app",
    createdAt: new Date("2026-01-01T00:00:00Z"),
  };

  it("marks demo accounts case-insensitively", () => {
    expect(isDemoUser("DEMO@velox.app", ["demo@velox.app"])).toBe(true);
    expect(toPublicUser(base, ["demo@velox.app"]).isDemo).toBe(true);
    expect(toPublicUser(base, []).isDemo).toBe(false);
  });

  it("builds a versioned avatar URL only when a picture exists", () => {
    expect(toPublicUser(base, []).avatarUrl).toBeNull();
    const at = new Date("2026-02-02T00:00:00Z");
    const user = toPublicUser({ ...base, avatarKey: "avatars/u1/x.png", avatarUpdatedAt: at }, []);
    expect(user.avatarUrl).toBe(`/api/v1/profile/avatar?v=${at.getTime()}`);
  });

  it("never exposes the storage key and defaults the name to null", () => {
    const user = toPublicUser({ ...base, avatarKey: "avatars/u1/x.png", name: "" }, []);
    expect(user).not.toHaveProperty("avatarKey");
    expect(user.name).toBeNull();
  });
});

describe("profile schemas", () => {
  it("trims names and enforces the length limit", () => {
    expect(nameSchema.parse("  Sanoj  ")).toBe("Sanoj");
    expect(nameSchema.safeParse("   ").success).toBe(false);
    expect(nameSchema.safeParse("a".repeat(61)).success).toBe(false);
    expect(nameSchema.safeParse("bad\u0000name").success).toBe(false);
  });

  it("keeps the name optional at sign-up and required when editing", () => {
    expect(registerSchema.safeParse({ email: "a@b.co", password: "0123456789" }).success).toBe(
      true,
    );
    expect(updateProfileSchema.safeParse({}).success).toBe(false);
  });
});
