import { ChatMessage, Conversation } from "@docmind/core";
import {
  ERROR_CODES,
  isObjectId,
  type Citation,
  type ConversationSummary,
  type StoredChatMessage,
} from "@docmind/shared";
import { AppError } from "../../lib/errors.js";

const LIST_LIMIT = 50;

const notFound = () => new AppError(404, ERROR_CODES.NOT_FOUND, "Conversation not found");

interface ConversationLike {
  _id: unknown;
  documentId: unknown;
  title: string;
  messageCount?: number | null;
  lastMessageAt?: Date | null;
  createdAt?: Date | null;
}

export function toSummary(c: ConversationLike): ConversationSummary {
  const created = c.createdAt ?? new Date(0);
  return {
    id: String(c._id),
    documentId: String(c.documentId),
    title: c.title,
    messageCount: c.messageCount ?? 0,
    lastMessageAt: (c.lastMessageAt ?? created).toISOString(),
    createdAt: created.toISOString(),
  };
}

interface MessageLike {
  _id: unknown;
  role: "user" | "assistant";
  content?: string | null;
  citations?: Citation[] | null;
  status?: "complete" | "error" | null;
  createdAt?: Date | null;
}

export function toStoredMessage(m: MessageLike): StoredChatMessage {
  return {
    id: String(m._id),
    role: m.role,
    content: m.content ?? "",
    citations: (m.citations ?? []).map((c) => ({
      index: c.index,
      chunkId: c.chunkId,
      documentId: c.documentId,
      page: c.page ?? null,
      ...(c.sectionTitle ? { sectionTitle: c.sectionTitle } : {}),
      quote: c.quote,
    })),
    status: m.status ?? "complete",
    createdAt: (m.createdAt ?? new Date(0)).toISOString(),
  };
}

export function createConversationsService() {
  async function findOwned(userId: string, id: string) {
    if (!isObjectId(id)) throw notFound();
    const conversation = await Conversation.findOne({ _id: id, userId }).lean();
    if (!conversation) throw notFound();
    return conversation;
  }

  return {
    async list(userId: string, documentId: string): Promise<ConversationSummary[]> {
      if (!isObjectId(documentId)) {
        throw new AppError(400, ERROR_CODES.VALIDATION_ERROR, "Invalid document ID");
      }
      const rows = await Conversation.find({ userId, documentId })
        .sort({ lastMessageAt: -1 })
        .limit(LIST_LIMIT)
        .lean();
      return rows.map((c) => toSummary(c as ConversationLike));
    },

    async get(
      userId: string,
      id: string,
    ): Promise<{ conversation: ConversationSummary; messages: StoredChatMessage[] }> {
      const conversation = await findOwned(userId, id);
      const messages = await ChatMessage.find({ conversationId: id, userId })
        .sort({ createdAt: 1, _id: 1 })
        .lean();
      return {
        conversation: toSummary(conversation as ConversationLike),
        messages: messages.map((m) => toStoredMessage(m as unknown as MessageLike)),
      };
    },

    async rename(userId: string, id: string, title: string): Promise<ConversationSummary> {
      await findOwned(userId, id);
      const updated = await Conversation.findOneAndUpdate(
        { _id: id, userId },
        { $set: { title } },
        { new: true },
      ).lean();
      if (!updated) throw notFound();
      return toSummary(updated as ConversationLike);
    },

    async remove(userId: string, id: string): Promise<void> {
      await findOwned(userId, id);
      await ChatMessage.deleteMany({ conversationId: id, userId });
      await Conversation.deleteOne({ _id: id, userId });
    },
  };
}

export type ConversationsService = ReturnType<typeof createConversationsService>;
