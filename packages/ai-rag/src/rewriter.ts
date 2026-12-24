import { GoogleGenAI } from "@google/genai";
import { buildRewritePrompt, cleanRewrite, type HistoryTurn } from "./history.js";

export interface QuestionRewriter {
  /** Turns a follow-up such as "what about the second one?" into a question that stands alone. */
  rewrite(question: string, history: readonly HistoryTurn[]): Promise<string>;
}

export interface RewriterOptions {
  apiKey: string;
  model?: string;
  /** Called when the model fails; the original question is used instead. */
  onError?: (err: unknown) => void;
}

export function createQuestionRewriter(options: RewriterOptions): QuestionRewriter {
  const client = new GoogleGenAI({ apiKey: options.apiKey, httpOptions: { apiVersion: "v1beta" } });
  const model = options.model ?? "gemini-3.5-flash-lite";

  return {
    async rewrite(question, history) {
      if (history.length === 0) return question;
      try {
        const res = await client.models.generateContent({
          model,
          contents: buildRewritePrompt(question, history),
          config: { temperature: 0, maxOutputTokens: 200 },
        });
        return cleanRewrite(question, res.text);
      } catch (err) {
        options.onError?.(err);
        return question;
      }
    },
  };
}
