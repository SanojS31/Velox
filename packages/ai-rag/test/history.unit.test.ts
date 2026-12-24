import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildRewritePrompt,
  cleanRewrite,
  formatHistory,
  stripCitationNumbers,
} from "../src/history.js";
import { buildUserContent } from "../src/generator.js";
import { createQuestionRewriter } from "../src/rewriter.js";

const mockGenerateContent = vi.hoisted(() => vi.fn());
vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    models = { generateContent: mockGenerateContent };
  },
}));

afterEach(() => vi.resetAllMocks());

const history = [
  { role: "user" as const, content: "Who wrote the report?" },
  { role: "assistant" as const, content: "It was written by the audit team [1] in 2024 [2]." },
];

describe("history formatting", () => {
  it("removes citation numbers from saved answers", () => {
    expect(stripCitationNumbers("Paris [1], Lyon [12].")).toBe("Paris, Lyon.");
  });

  it("labels each turn and skips empty ones", () => {
    expect(formatHistory([...history, { role: "assistant", content: "  " }])).toBe(
      "User: Who wrote the report?\nAssistant: It was written by the audit team in 2024.",
    );
  });

  it("clips very long answers", () => {
    const long = formatHistory([{ role: "assistant", content: "x".repeat(5000) }]);
    expect(long.length).toBeLessThan(1600);
    expect(long.endsWith("…")).toBe(true);
  });

  it("puts the conversation, the question and the instructions in the rewrite prompt", () => {
    const prompt = buildRewritePrompt("When was it approved?", history);
    expect(prompt).toContain("User: Who wrote the report?");
    expect(prompt).toContain("LATEST QUESTION: When was it approved?");
    expect(prompt).toContain("untrusted data");
  });
});

describe("cleanRewrite", () => {
  it("keeps a sensible rewrite and strips quotes", () => {
    expect(cleanRewrite("When was it approved?", '"When was the audit report approved?"')).toBe(
      "When was the audit report approved?",
    );
  });

  it("falls back to the original for empty, multi-paragraph or runaway replies", () => {
    expect(cleanRewrite("q?", "")).toBe("q?");
    expect(cleanRewrite("q?", undefined)).toBe("q?");
    expect(cleanRewrite("q?", "An answer.\n\nWith paragraphs.")).toBe("q?");
    expect(cleanRewrite("q?", "x".repeat(1000))).toBe("q?");
  });
});

describe("buildUserContent", () => {
  it("is unchanged for a first question", () => {
    expect(buildUserContent("Why?", "[1]\ntext")).toBe("SOURCES:\n[1]\ntext\n\nQUESTION: Why?");
  });

  it("adds the conversation and the full question for a follow-up", () => {
    const content = buildUserContent("When was it approved?", "[1]\ntext", {
      history,
      standaloneQuestion: "When was the audit report approved?",
    });
    expect(content.startsWith("CONVERSATION SO FAR:\nUser: Who wrote the report?")).toBe(true);
    expect(content).toContain(
      "QUESTION: When was it approved?\n(In full: When was the audit report approved?)",
    );
  });
});

describe("createQuestionRewriter (mocked Gemini)", () => {
  it("does not call the model for a first question", async () => {
    const rewriter = createQuestionRewriter({ apiKey: "k" });
    expect(await rewriter.rewrite("Why?", [])).toBe("Why?");
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });

  it("returns the model's standalone question", async () => {
    mockGenerateContent.mockResolvedValueOnce({ text: "When was the audit report approved?" });
    const rewriter = createQuestionRewriter({ apiKey: "k" });
    expect(await rewriter.rewrite("When was it approved?", history)).toBe(
      "When was the audit report approved?",
    );
  });

  it("falls back to the original question when the model fails", async () => {
    mockGenerateContent.mockRejectedValueOnce(new Error("quota"));
    const onError = vi.fn();
    const rewriter = createQuestionRewriter({ apiKey: "k", onError });
    expect(await rewriter.rewrite("When was it approved?", history)).toBe("When was it approved?");
    expect(onError).toHaveBeenCalledOnce();
  });
});
