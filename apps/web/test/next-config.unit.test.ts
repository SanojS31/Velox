import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "next-config-"));
  mkdirSync(path.join(root, "apps/web"), { recursive: true });
  vi.spyOn(process, "cwd").mockReturnValue(path.join(root, "apps/web"));
  vi.stubEnv("API_ORIGIN", undefined);
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

async function destination(): Promise<string | undefined> {
  const { default: config } = await import("../next.config");
  const rules = await config.rewrites?.();
  return Array.isArray(rules) ? rules[0]?.destination : undefined;
}

describe("API rewrite", () => {
  it("defaults to the local API", async () => {
    expect(await destination()).toBe("http://localhost:4000/api/v1/:path*");
  });

  it("uses API_ORIGIN from the environment, with or without a trailing slash", async () => {
    vi.stubEnv("API_ORIGIN", "https://api.example.com/");
    expect(await destination()).toBe("https://api.example.com/api/v1/:path*");
  });

  it("reads API_ORIGIN from the root .env without loading the other values", async () => {
    writeFileSync(path.join(root, ".env"), "API_ORIGIN=http://localhost:5000\nNC_TEST_SECRET=x\n");
    expect(await destination()).toBe("http://localhost:5000/api/v1/:path*");
    expect(process.env.NC_TEST_SECRET).toBeUndefined();
  });
});

describe("standalone output", () => {
  it("is off by default, so Vercel builds as usual", async () => {
    vi.stubEnv("NEXT_OUTPUT", undefined);
    const { default: config } = await import("../next.config");
    expect(config.output).toBeUndefined();
  });

  it("is on for the Docker image, tracing files from the monorepo root", async () => {
    vi.stubEnv("NEXT_OUTPUT", "standalone");
    const { default: config } = await import("../next.config");
    expect(config.output).toBe("standalone");
    expect(config.outputFileTracingRoot).toBe(root);
  });
});
