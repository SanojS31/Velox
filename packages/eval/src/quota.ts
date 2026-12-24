/** Gemini's free tier allows a fixed number of requests per model per day. */
export function isDailyQuota(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  const message = err instanceof Error ? err.message : String(err);
  return status === 429 && /per ?day|PerDay/i.test(message);
}

/** "Please retry in 17h30m40s" from Gemini's message, if it says. */
export function retryHint(message: string): string {
  const wait = /retry in ((?:\d+h)?(?:\d+m)?(?:\d+)?)(?:\.\d+)?s/i.exec(message)?.[1];
  return wait ? `Gemini says to retry in ${wait}s.` : "";
}
