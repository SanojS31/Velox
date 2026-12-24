import { Router } from "express";
import { pingMongo, pingRedis, type RedisClient, type Storage } from "@docmind/core";

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

interface Deps {
  redis: RedisClient;
  storage: Storage;
}

export function createHealthRouter({ redis, storage }: Deps): Router {
  const router = Router();

  // The commit this process runs, so a deploy pipeline can tell when its version is live. Render
  // sets RENDER_GIT_COMMIT; a Docker image gets GIT_COMMIT at build time.
  const commit = process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || null;

  // Liveness: the process is up. Does not touch dependencies.
  router.get("/health", (_req, res) => {
    res.json({ status: "ok", commit });
  });

  // Readiness: the process can serve traffic, so its dependencies must answer.
  router.get("/ready", async (_req, res) => {
    const check = (fn: () => Promise<void>) =>
      withTimeout(fn(), 2000).then(
        () => "ok" as const,
        () => "down" as const,
      );
    const [mongo, redisStatus, storageStatus] = await Promise.all([
      check(() => pingMongo()),
      check(() => pingRedis(redis)),
      check(() => storage.ping()),
    ]);
    const ready = mongo === "ok" && redisStatus === "ok" && storageStatus === "ok";
    res.status(ready ? 200 : 503).json({
      status: ready ? "ready" : "not_ready",
      checks: { mongo, redis: redisStatus, storage: storageStatus },
    });
  });

  return router;
}
