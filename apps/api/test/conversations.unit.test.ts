import { describe, expect, it } from "vitest";
import { titleFrom } from "../src/modules/conversations/title.js";
import { toStoredMessage, toSummary } from "../src/modules/conversations/conversations.service.js";

describe("titleFrom", () => {
  it("uses the question, with spaces tidied", () => {
    expect(titleFrom("  When   are\nrefunds paid? ")).toBe("When are refunds paid?");
  });

  it("cuts long questions at a word boundary", () => {
    const title = titleFrom(`${"refund ".repeat(30)}policy`);
    expect(title.length).toBeLessThanOrEqual(80);
    expect(title.endsWith("refund…")).toBe(true);
  });

  it("names an empty question", () => {
    expect(titleFrom("   ")).toBe("New chat");
  });
});

describe("mappers", () => {
  it("turns stored rows into API objects", () => {
    const at = new Date("2026-03-01T10:00:00Z");
    expect(
      toSummary({
        _id: "c1",
        documentId: "d1",
        title: "T",
        messageCount: 2,
        lastMessageAt: at,
        createdAt: at,
      }),
    ).toEqual({
      id: "c1",
      documentId: "d1",
      title: "T",
      messageCount: 2,
      lastMessageAt: at.toISOString(),
      createdAt: at.toISOString(),
    });
    expect(
      toStoredMessage({
        _id: "m1",
        role: "assistant",
        content: "A [1].",
        citations: [{ index: 1, chunkId: "c", documentId: "d", page: null, quote: "q" }],
        createdAt: at,
      }),
    ).toEqual({
      id: "m1",
      role: "assistant",
      content: "A [1].",
      citations: [{ index: 1, chunkId: "c", documentId: "d", page: null, quote: "q" }],
      status: "complete",
      createdAt: at.toISOString(),
    });
  });
});
