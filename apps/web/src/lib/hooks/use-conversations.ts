"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { Citation } from "./use-chat";

// Mirrors ConversationSummary and StoredChatMessage in packages/shared/src/chat.ts.
export interface ConversationSummary {
  id: string;
  documentId: string;
  title: string;
  messageCount: number;
  lastMessageAt: string;
  createdAt: string;
}

export interface StoredChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: Citation[];
  status: "complete" | "error";
  createdAt: string;
}

export const conversationsKey = (documentId: string) => ["conversations", documentId] as const;
export const conversationKey = (id: string) => ["conversation", id] as const;

export function useConversations(documentId: string) {
  return useQuery({
    queryKey: conversationsKey(documentId),
    queryFn: () =>
      api<{ conversations: ConversationSummary[] }>(
        `/conversations?documentId=${encodeURIComponent(documentId)}`,
      ),
    select: (data) => data.conversations,
    enabled: !!documentId,
  });
}

export function fetchConversation(id: string) {
  return api<{ conversation: ConversationSummary; messages: StoredChatMessage[] }>(
    `/conversations/${encodeURIComponent(id)}`,
  );
}

export function useRenameConversation(documentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) =>
      api<{ conversation: ConversationSummary }>(`/conversations/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ title }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: conversationsKey(documentId) }),
  });
}

export function useDeleteConversation(documentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<void>(`/conversations/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: (_data, id) => {
      qc.removeQueries({ queryKey: conversationKey(id) });
      return qc.invalidateQueries({ queryKey: conversationsKey(documentId) });
    },
  });
}
