import { GoogleGenAI } from "@google/genai";
import type { ChatEvent, Citation } from "@docmind/shared";
import { groupCitations, streamWithCitations, type DroppedQuote } from "./citations.js";
import { formatHistory, type HistoryTurn } from "./history.js";
import { buildContextBlock, buildSystemPrompt } from "./prompt.js";
import type { RetrievedChunk } from "./retriever.js";

export type { ChatEvent };

export interface GeneratorOptions {
  apiKey: string;
  model?: string;
  /** Called for every quote that was removed because it is not in its source. */
  onDroppedQuote?: (dropped: DroppedQuote & { documentId: string }) => void;
  /** Called for every piece of broken marker syntax that was removed from an answer. */
  onLeftoverMarker?: (leftover: { text: string; documentId: string }) => void;
  /** Called when Gemini fails. By default the error is logged to the console. */
  onError?: (err: unknown) => void;
}

export interface GenerateContext {
  /** Earlier questions and answers in the conversation, oldest first. */
  history?: readonly HistoryTurn[];
  /** The question rewritten to stand on its own, when it differs from what the user typed. */
  standaloneQuestion?: string;
}

export interface Generator {
  generate(
    question: string,
    chunks: RetrievedChunk[],
    documentId: string,
    context?: GenerateContext,
  ): AsyncGenerator<ChatEvent, void, unknown>;
}

/** The user turn sent to the model: earlier conversation, sources, then the question. */
export function buildUserContent(
  question: string,
  contextBlock: string,
  context: GenerateContext = {},
): string {
  const parts: string[] = [];
  const history = context.history?.length ? formatHistory(context.history) : "";
  if (history) parts.push(`CONVERSATION SO FAR:\n${history}`);
  parts.push(`SOURCES:\n${contextBlock}`);
  let q = `QUESTION: ${question}`;
  const standalone = context.standaloneQuestion?.trim();
  if (standalone && standalone !== question.trim()) q += `\n(In full: ${standalone})`;
  parts.push(q);
  return parts.join("\n\n");
}

async function* textOf(stream: AsyncIterable<{ text?: string }>): AsyncGenerator<string> {
  for await (const { text } of stream) {
    if (text) yield text;
  }
}

export function createGenerator(options: GeneratorOptions): Generator {
  const client = new GoogleGenAI({
    apiKey: options.apiKey,
    httpOptions: { apiVersion: "v1beta" },
  });
  const model = options.model ?? "gemini-3.5-flash-lite";

  return {
    async *generate(question, chunks, documentId, context) {
      const verified: Citation[] = [];
      try {
        const contextBlock = buildContextBlock(chunks.map((c, i) => ({ ...c, index: i + 1 })));

        const stream = await client.models.generateContentStream({
          model,
          config: { systemInstruction: buildSystemPrompt() },
          contents: buildUserContent(question, contextBlock, context),
        });

        const events = streamWithCitations(textOf(stream), {
          chunks,
          documentId,
          onDropped: (dropped) => options.onDroppedQuote?.({ ...dropped, documentId }),
          onLeftover: (text) => options.onLeftoverMarker?.({ text, documentId }),
        });
        for await (const event of events) {
          if (event.type === "citation") verified.push(event);
          yield event;
        }
      } catch (err) {
        if (options.onError) {
          options.onError(err);
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          console.error("[generator] Gemini error:", msg, err);
        }
        yield { type: "error", message: "Failed to generate answer" };
        yield { type: "done", citations: groupCitations(verified) };
      }
    },
  };
}
