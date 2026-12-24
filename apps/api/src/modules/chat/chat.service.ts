import type { Generator, HistoryTurn, QuestionRewriter, Retriever } from "@docmind/ai-rag";
import { ChatMessage, Conversation, Document } from "@docmind/core";
import {
  CHAT_HISTORY_MESSAGES,
  DOCUMENT_STATUS,
  NO_ANSWER_TEXT,
  type ChatEvent,
  type Citation,
} from "@docmind/shared";
import type { Logger } from "../../lib/logger.js";
import { titleFrom } from "../conversations/title.js";

export interface ChatDeps {
  retriever: Retriever;
  generator: Generator;
  /** Rewrites follow-up questions before retrieval. Without it, questions are searched as typed. */
  rewriter?: QuestionRewriter;
  logger: Logger;
}

export interface ChatRequest {
  userId: string;
  documentId: string;
  question: string;
  /** Continue this conversation; omit to start a new one. */
  conversationId?: string;
}

/** What the user saw of the answer, rebuilt from the events so it can be saved. */
class AnswerRecorder {
  content = "";
  citations: Citation[] = [];
  failed = false;

  record(event: ChatEvent): void {
    switch (event.type) {
      case "chunk":
        this.content += event.text;
        break;
      case "citation":
        this.citations.push({
          index: event.index,
          chunkId: event.chunkId,
          documentId: event.documentId,
          page: event.page,
          ...(event.sectionTitle ? { sectionTitle: event.sectionTitle } : {}),
          quote: event.quote,
        });
        break;
      case "replace":
        this.content = event.text;
        this.citations = [];
        break;
      case "error":
        this.failed = true;
        break;
      default:
        break;
    }
  }
}

export function createChatService(deps: ChatDeps) {
  async function loadHistory(conversationId: string, userId: string): Promise<HistoryTurn[]> {
    const rows = await ChatMessage.find({ conversationId, userId, status: "complete" })
      .sort({ createdAt: -1, _id: -1 })
      .limit(CHAT_HISTORY_MESSAGES)
      .lean();
    return rows
      .reverse()
      .map((m) => ({ role: m.role as HistoryTurn["role"], content: (m.content as string) ?? "" }));
  }

  return {
    async *ask(request: ChatRequest): AsyncGenerator<ChatEvent, void, unknown> {
      const { userId, documentId, question, conversationId } = request;

      const doc = await Document.findOne({ _id: documentId, userId });
      if (!doc) {
        yield { type: "error", message: "Document not found" };
        yield { type: "done", citations: [] };
        return;
      }
      if (doc.status !== DOCUMENT_STATUS.INDEXED) {
        yield { type: "error", message: "Document is not ready for questions" };
        yield { type: "done", citations: [] };
        return;
      }

      const conversation = conversationId
        ? await Conversation.findOne({ _id: conversationId, userId, documentId })
        : await Conversation.create({ userId, documentId, title: titleFrom(question) });
      if (!conversation) {
        yield { type: "error", message: "Conversation not found" };
        yield { type: "done", citations: [] };
        return;
      }
      const convoId = String(conversation._id);
      yield { type: "conversation", id: convoId, title: conversation.title };

      const history = conversationId ? await loadHistory(convoId, userId) : [];
      await ChatMessage.create({
        conversationId: convoId,
        userId,
        documentId,
        role: "user",
        content: question,
      });

      const answer = new AnswerRecorder();
      try {
        const standalone =
          deps.rewriter && history.length > 0
            ? await deps.rewriter.rewrite(question, history)
            : question;

        const chunks = await deps.retriever.retrieve(standalone, userId, documentId);
        if (chunks.length === 0) {
          const events: ChatEvent[] = [
            { type: "chunk", text: NO_ANSWER_TEXT },
            { type: "done", citations: [] },
          ];
          for (const event of events) {
            answer.record(event);
            yield event;
          }
          return;
        }

        const events = deps.generator.generate(question, chunks, documentId, {
          history,
          standaloneQuestion: standalone,
        });
        for await (const event of events) {
          answer.record(event);
          yield event;
        }
      } catch (err) {
        answer.failed = true;
        throw err;
      } finally {
        // Saved even when the stream failed or the user left, so the conversation stays complete.
        try {
          await ChatMessage.create({
            conversationId: convoId,
            userId,
            documentId,
            role: "assistant",
            content: answer.content,
            citations: answer.citations,
            status: answer.failed ? "error" : "complete",
          });
          await Conversation.updateOne(
            { _id: convoId, userId },
            { $set: { lastMessageAt: new Date() }, $inc: { messageCount: 2 } },
          );
        } catch (err) {
          deps.logger.error({ err, conversationId: convoId }, "could not save the answer");
        }
      }
    },
  };
}

export type ChatService = ReturnType<typeof createChatService>;
