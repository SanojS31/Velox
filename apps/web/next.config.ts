import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import type { NextConfig } from "next";

// Next only reads .env files in apps/web. Pick the one setting it needs from the root .env, so the
// API's secrets never enter this process.
const rootEnv = path.resolve(process.cwd(), "../../.env");
const apiOrigin = (
  process.env.API_ORIGIN ||
  (existsSync(rootEnv) && parseEnv(readFileSync(rootEnv, "utf8")).API_ORIGIN) ||
  "http://localhost:4000"
).replace(/\/+$/, "");

// The Docker image runs Next's standalone server. Vercel builds without it.
const standalone = process.env.NEXT_OUTPUT === "standalone";

const nextConfig: NextConfig = {
  ...(standalone
    ? {
        output: "standalone" as const,
        // Trace files from the monorepo root, where pnpm keeps the packages.
        outputFileTracingRoot: path.resolve(process.cwd(), "../.."),
      }
    : {}),
  // Hides the Next.js "N" dev badge (dev only; never shown in production).
  devIndicators: false,
  // Lets a verification build go to its own folder instead of the dev server's .next.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  async rewrites() {
    return [
      {
        source: "/api/v1/:path*",
        destination: `${apiOrigin}/api/v1/:path*`,
      },
    ];
  },
};

export default nextConfig;
