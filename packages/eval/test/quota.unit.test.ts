import { describe, expect, it } from "vitest";
import { isDailyQuota, retryHint } from "../src/quota.js";

const dailyMessage =
  "Quota exceeded for metric: generate_content_free_tier_requests, limit: 500. " +
  "Generate content requests per day limit exceeded on Free Tier. Please retry in 17h30m40.589745811s.";

const apiError = (status: number, message: string) => Object.assign(new Error(message), { status });

describe("daily quota", () => {
  it("recognises Gemini's per-day limit", () => {
    expect(isDailyQuota(apiError(429, dailyMessage))).toBe(true);
  });

  it("does not stop for a per-minute limit or another error", () => {
    expect(isDailyQuota(apiError(429, "Requests per minute limit exceeded"))).toBe(false);
    expect(isDailyQuota(apiError(500, "per day"))).toBe(false);
    expect(isDailyQuota(new Error(dailyMessage))).toBe(false);
  });

  it("reads the wait time from the message", () => {
    expect(retryHint(dailyMessage)).toBe("Gemini says to retry in 17h30m40s.");
    expect(retryHint("no time here")).toBe("");
  });
});
