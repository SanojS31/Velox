"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
import {
  useConversations,
  useDeleteConversation,
  useRenameConversation,
  type ConversationSummary,
} from "@/lib/hooks/use-conversations";
import { ConfirmModal } from "@/components/ui/confirm-modal";
import { groupChats } from "@/lib/chat-groups";

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "3 minutes ago", "yesterday", "last week". */
export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ["second", 60],
    ["minute", 60],
    ["hour", 24],
    ["day", 7],
    ["week", 4.35],
    ["month", 12],
    ["year", Infinity],
  ];
  let value = seconds;
  for (const [unit, size] of steps) {
    if (Math.abs(value) < size) {
      return unit === "second" ? "just now" : rtf.format(Math.round(value), unit);
    }
    value /= size;
  }
  return "";
}

interface ConversationPanelProps {
  documentId: string;
  activeId: string | null;
  /** Switching is blocked while an answer streams. */
  disabled: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDeleted: (id: string) => void;
  onClose: () => void;
}

/** The list of saved chats about this document, shown over the chat like a drawer. */
export function ConversationPanel({
  documentId,
  activeId,
  disabled,
  onSelect,
  onNew,
  onDeleted,
  onClose,
}: ConversationPanelProps) {
  const { data: conversations, isLoading, error } = useConversations(documentId);
  const [deleting, setDeleting] = useState<ConversationSummary | null>(null);
  const remove = useDeleteConversation(documentId);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && !deleting) onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, deleting]);

  async function confirmDelete() {
    if (!deleting) return;
    const id = deleting.id;
    setDeleting(null);
    await remove.mutateAsync(id).catch(() => undefined);
    onDeleted(id);
  }

  return (
    <>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.15 }}
        className="absolute inset-0 z-20 bg-white/40 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <motion.aside
        aria-label="Chats"
        initial={{ x: -16, opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        exit={{ x: -16, opacity: 0 }}
        transition={{ duration: 0.18, ease: "easeOut" }}
        className="absolute inset-y-0 left-0 z-30 flex w-72 max-w-[85%] flex-col border-r border-neutral-200 bg-white/95 backdrop-blur-md"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-neutral-200 px-3">
          <h2 className="px-1 text-sm font-semibold tracking-tight text-neutral-950">Chats</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close chats"
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition-colors duration-150 hover:bg-neutral-100 hover:text-neutral-950"
          >
            <X size={16} strokeWidth={1.75} aria-hidden />
          </button>
        </div>

        <div className="p-3">
          <button
            type="button"
            onClick={onNew}
            disabled={disabled}
            className="flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-neutral-950 text-sm font-medium text-white transition-colors duration-150 hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus size={16} strokeWidth={2} aria-hidden />
            New chat
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {isLoading ? (
            <div className="flex flex-col gap-2 px-1" aria-busy="true">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="skeleton h-12" />
              ))}
            </div>
          ) : error ? (
            <p className="px-2 text-sm text-danger">Could not load your chats.</p>
          ) : !conversations?.length ? (
            <p className="px-2 pt-2 text-sm text-neutral-500">
              No saved chats yet. Ask a question to start one.
            </p>
          ) : (
            <div className="flex flex-col gap-4">
              {groupChats(conversations).map((group) => (
                <section key={group.label} aria-label={group.label}>
                  <h3 className="px-3 pb-1 text-xs font-medium text-neutral-500">{group.label}</h3>
                  <ul className="flex flex-col gap-0.5">
                    {group.items.map((c) => (
                      <ConversationRow
                        key={c.id}
                        documentId={documentId}
                        conversation={c}
                        active={c.id === activeId}
                        disabled={disabled}
                        onSelect={() => onSelect(c.id)}
                        onDelete={() => setDeleting(c)}
                      />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>
      </motion.aside>

      <ConfirmModal
        isOpen={deleting !== null}
        title="Delete this chat?"
        message={`"${deleting?.title ?? ""}" and all its messages will be deleted. This cannot be undone.`}
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
      />
    </>
  );
}

interface RowProps {
  documentId: string;
  conversation: ConversationSummary;
  active: boolean;
  disabled: boolean;
  onSelect: () => void;
  onDelete: () => void;
}

function ConversationRow({
  documentId,
  conversation,
  active,
  disabled,
  onSelect,
  onDelete,
}: RowProps) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(conversation.title);
  const input = useRef<HTMLInputElement>(null);
  const rename = useRenameConversation(documentId);

  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);

  // A rename saved elsewhere (or the server's first title) replaces the shown one.
  useEffect(() => {
    if (!editing) setTitle(conversation.title);
  }, [conversation.title, editing]);

  function save() {
    const next = title.trim();
    setEditing(false);
    if (!next || next === conversation.title) {
      setTitle(conversation.title);
      return;
    }
    rename.mutate(
      { id: conversation.id, title: next },
      { onError: () => setTitle(conversation.title) },
    );
  }

  const iconButton =
    "flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-neutral-400 transition-colors duration-150 hover:bg-neutral-200/70 hover:text-neutral-950";

  if (editing) {
    return (
      <li className="flex items-center gap-1 rounded-lg bg-neutral-100 px-2 py-1.5">
        <input
          ref={input}
          value={title}
          maxLength={80}
          aria-label="Chat title"
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
            if (e.key === "Escape") {
              e.stopPropagation();
              setTitle(conversation.title);
              setEditing(false);
            }
          }}
          onBlur={save}
          className="h-7 min-w-0 flex-1 rounded-md border border-neutral-300 bg-white px-2 text-sm text-neutral-950 outline-none focus:border-neutral-950"
        />
        <button type="button" aria-label="Save title" onMouseDown={save} className={iconButton}>
          <Check size={14} strokeWidth={2} aria-hidden />
        </button>
      </li>
    );
  }

  return (
    <li
      className={`group relative flex items-center rounded-lg transition-colors duration-150 ${
        active ? "bg-neutral-100" : "hover:bg-neutral-50"
      }`}
    >
      <button
        type="button"
        onClick={onSelect}
        disabled={disabled && !active}
        aria-current={active ? "true" : undefined}
        className="min-w-0 flex-1 cursor-pointer px-3 py-2 text-left disabled:cursor-not-allowed disabled:opacity-60"
      >
        <span className="block truncate text-sm text-neutral-950">{title}</span>
        <span className="mt-0.5 block text-xs text-neutral-500">
          {timeAgo(conversation.lastMessageAt)}
        </span>
      </button>
      <div className="mr-1.5 flex shrink-0 gap-0.5 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100">
        <button
          type="button"
          aria-label={`Rename "${conversation.title}"`}
          onClick={() => setEditing(true)}
          className={iconButton}
        >
          <Pencil size={13} strokeWidth={1.75} aria-hidden />
        </button>
        <button
          type="button"
          aria-label={`Delete "${conversation.title}"`}
          onClick={onDelete}
          disabled={disabled && active}
          className={`${iconButton} hover:text-danger disabled:cursor-not-allowed disabled:opacity-40`}
        >
          <Trash2 size={13} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
    </li>
  );
}
