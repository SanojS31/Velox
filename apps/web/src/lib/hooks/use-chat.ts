"use client";

import { useCallback, useRef, useState } from "react";
import { getCsrfToken } from "@/lib/api";

// These types mirror packages/shared/src/chat.ts, which also documents the event stream.
// The grouping in `done` is left out: sources are built from the `citation` events, with numbers.

/** A quote the server has verified against the document. */
export interface Citation {
  index: number;
  chunkId: string;
  documentId: string;
  /** null for formats without pages (DOCX, TXT). */
  page: number | null;
  sectionTitle?: string;
  quote: string;
}

type ChatEvent =
  | { type: "conversation"; id: string; title: string }
  | { type: "chunk"; text: string }
  | ({ type: "citation" } & Citation)
  | { type: "replace"; text: string }
  | { type: "error"; message: string }
  | { type: "done" };

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** One per [index] in the answer, in the same order. */
  citations?: Citation[];
  isStreaming?: boolean;
}

export interface UseChatReturn {
  messages: ChatMessage[];
  sendMessage: (content: string) => void;
  isStreaming: boolean;
  error: string | null;
  /** Stops any answer in progress and shows these messages instead (empty for a new chat). */
  replaceMessages: (messages: ChatMessage[]) => void;
}

export interface UseChatOptions {
  /** The conversation questions are added to; null starts a new one with the next question. */
  conversationId: string | null;
  /** The server named the conversation the question was saved in (sent first in every answer). */
  onConversation?: (conversation: { id: string; title: string }) => void;
  /** An answer finished, successfully or not. */
  onSettled?: () => void;
}

function parseEvent(block: string): ChatEvent | null {
  const data = block.split("\n").find((line) => line.startsWith("data: "));
  return data ? (JSON.parse(data.slice(6)) as ChatEvent) : null;
}

function applyEvent(message: ChatMessage, event: ChatEvent): ChatMessage {
  switch (event.type) {
    case "chunk":
      return { ...message, content: message.content + event.text };
    case "citation":
      return { ...message, citations: [...(message.citations ?? []), event] };
    case "replace":
      return { ...message, content: event.text, citations: [] };
    case "done":
      return { ...message, isStreaming: false };
    default:
      return message;
  }
}

let nextId = 0;
function msgId() {
  return `msg-${Date.now()}-${nextId++}`;
}

export function useChat(documentId: string, options: UseChatOptions): UseChatReturn {
  const { conversationId, onConversation, onSettled } = options;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const sendMessage = useCallback(
    async (content: string) => {
      if (isStreaming || !content.trim()) return;

      setError(null);
      const userMsg: ChatMessage = { id: msgId(), role: "user", content };
      const assistantId = msgId();
      const assistantMsg: ChatMessage = {
        id: assistantId,
        role: "assistant",
        content: "",
        isStreaming: true,
      };
      const update = (change: (message: ChatMessage) => ChatMessage) =>
        setMessages((prev) => prev.map((m) => (m.id === assistantId ? change(m) : m)));

      setMessages((prev) => [...prev, userMsg, assistantMsg]);
      setIsStreaming(true);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const res = await fetch("/api/v1/chat", {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "x-csrf-token": getCsrfToken(),
            Accept: "text/event-stream",
          },
          body: JSON.stringify({
            question: content,
            documentId,
            ...(conversationId ? { conversationId } : {}),
          }),
          signal: controller.signal,
        });

        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
          throw new Error(body.error?.message ?? "Request failed");
        }

        const reader = res.body?.getReader();
        if (!reader) throw new Error("No response stream");

        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split("\n\n");
          buffer = blocks.pop() ?? "";

          for (const block of blocks) {
            const event = parseEvent(block);
            if (!event) continue;
            if (event.type === "error") {
              if (abortRef.current === controller) setError(event.message);
            } else if (event.type === "conversation") {
              // Ignore it if the user has moved to another conversation in the meantime.
              if (abortRef.current === controller) onConversation?.(event);
            } else update((m) => applyEvent(m, event));
          }
        }
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          setError(err instanceof Error ? err.message : "Connection failed");
        }
      } finally {
        update((m) => (m.isStreaming ? { ...m, isStreaming: false } : m));
        if (abortRef.current === controller) {
          setIsStreaming(false);
          abortRef.current = null;
        }
        onSettled?.();
      }
    },
    [documentId, isStreaming, conversationId, onConversation, onSettled],
  );

  const replaceMessages = useCallback((next: ChatMessage[]) => {
    abortRef.current?.abort();
    abortRef.current = null;
    setMessages(next);
    setError(null);
    setIsStreaming(false);
  }, []);

  return { messages, sendMessage, isStreaming, error, replaceMessages };
}
