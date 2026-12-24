"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, MessagesSquare, PanelLeftClose, SquarePen, X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import type { Document } from "@/lib/hooks/use-documents";
import { useChat, type ChatMessage, type Citation } from "@/lib/hooks/use-chat";
import {
  conversationsKey,
  fetchConversation,
  useConversations,
  type StoredChatMessage,
} from "@/lib/hooks/use-conversations";
import { UserMenu } from "@/components/profile/user-menu";
import { ConversationPanel } from "./conversation-panel";
import { quoteKey } from "@/lib/citation-numbers";
import { useMediaQuery } from "@/lib/hooks/use-media-query";
import type { ViewerTarget } from "@/lib/viewer/highlight";
import { DocumentViewer, ViewerButton } from "@/components/viewer/document-viewer";
import { SplitView } from "@/components/viewer/split-view";
import { ViewerSheet } from "@/components/viewer/viewer-sheet";
import { CrystalOrb } from "@/components/visual/crystal/crystal-orb";
import { ChatInput } from "./chat-input";
import { MessageList } from "./message-list";

const DESKTOP = "(min-width: 1024px)";

const suggestions = [
  "Summarize this document",
  "What are the key findings?",
  "List the main topics",
  "Extract important numbers",
];

function BackButton() {
  return (
    <Link
      href="/documents"
      aria-label="Back to library"
      title="Back to library"
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-500 transition-colors duration-150 hover:bg-neutral-100 hover:text-neutral-950"
    >
      <ArrowLeft size={16} strokeWidth={1.75} aria-hidden />
    </Link>
  );
}

const FAILED_ANSWER = "This answer could not be completed. Try asking again.";

function toChatMessage(m: StoredChatMessage): ChatMessage {
  const failed = m.role === "assistant" && m.status === "error" && !m.content.trim();
  return {
    id: m.id,
    role: m.role,
    content: failed ? FAILED_ANSWER : m.content,
    citations: m.citations,
  };
}

function HeaderButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-neutral-500 transition-colors duration-150 hover:bg-neutral-100 hover:text-neutral-950"
    >
      {children}
    </button>
  );
}

/** The chat next to the document on large screens, with the document in a bottom sheet below that. */
export function ChatWorkspace({ doc }: { doc: Document }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const [activeId, setActiveId] = useState<string | null>(() => searchParams.get("c"));
  const [panelOpen, setPanelOpen] = useState(false);
  const [loadingConversation, setLoadingConversation] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { data: conversations } = useConversations(doc.id);

  // Keeps the open conversation in the address, so a refresh or a shared tab reopens it.
  const showInUrl = useCallback(
    (id: string | null) =>
      router.replace(id ? `${pathname}?c=${encodeURIComponent(id)}` : pathname, { scroll: false }),
    [router, pathname],
  );

  const onConversation = useCallback(
    ({ id }: { id: string; title: string }) => {
      setActiveId(id);
      showInUrl(id);
      void queryClient.invalidateQueries({ queryKey: conversationsKey(doc.id) });
    },
    [showInUrl, queryClient, doc.id],
  );
  const onSettled = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: conversationsKey(doc.id) }),
    [queryClient, doc.id],
  );

  const { messages, sendMessage, isStreaming, error, replaceMessages } = useChat(doc.id, {
    conversationId: activeId,
    onConversation,
    onSettled,
  });

  const loadToken = useRef(0);
  const openConversation = useCallback(
    async (id: string) => {
      const token = ++loadToken.current;
      setPanelOpen(false);
      setActiveId(id);
      setLoadError(null);
      setLoadingConversation(true);
      replaceMessages([]);
      showInUrl(id);
      try {
        const { messages: stored } = await fetchConversation(id);
        if (token === loadToken.current) replaceMessages(stored.map(toChatMessage));
      } catch {
        if (token === loadToken.current) {
          setActiveId(null);
          showInUrl(null);
          setLoadError("That chat could not be opened. It may have been deleted.");
        }
      } finally {
        if (token === loadToken.current) setLoadingConversation(false);
      }
    },
    [replaceMessages, showInUrl],
  );

  const startNewChat = useCallback(() => {
    loadToken.current++;
    setPanelOpen(false);
    setActiveId(null);
    setLoadError(null);
    setLoadingConversation(false);
    replaceMessages([]);
    showInUrl(null);
  }, [replaceMessages, showInUrl]);

  // Opens the conversation named in the address once, when the page loads.
  const initialId = useRef(searchParams.get("c"));
  useEffect(() => {
    if (initialId.current) void openConversation(initialId.current);
    initialId.current = null;
  }, [openConversation]);

  const activeTitle = conversations?.find((c) => c.id === activeId)?.title;
  const isDesktop = useMediaQuery(DESKTOP);
  const [collapsed, setCollapsed] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [target, setTarget] = useState<ViewerTarget | null>(null);
  const [foundPages, setFoundPages] = useState<ReadonlyMap<string, number>>(new Map());
  const docked = isDesktop && !collapsed;

  const openViewer = useCallback(() => {
    if (isDesktop) setCollapsed(false);
    else setSheetOpen(true);
  }, [isDesktop]);

  const closeViewer = () => {
    if (isDesktop) setCollapsed(true);
    else setSheetOpen(false);
    // Opening the document again later should not jump back to an old quote.
    setTarget(null);
  };

  const highlight = useCallback(
    ({ page, chunkId, quote }: Citation) => setTarget({ id: Date.now(), page, chunkId, quote }),
    [],
  );
  const cite = useCallback(
    (citation: Citation) => {
      if (docked) highlight(citation);
    },
    [docked, highlight],
  );
  const show = useCallback(
    (citation: Citation) => {
      openViewer();
      highlight(citation);
    },
    [openViewer, highlight],
  );
  const correctPage = useCallback(
    (quote: ViewerTarget, page: number) =>
      setFoundPages((prev) => new Map(prev).set(quoteKey(quote), page)),
    [],
  );

  const chat = (
    <section aria-label="Chat" className="relative flex h-full min-w-0 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-1 border-b border-neutral-200 px-3">
        {!docked && <BackButton />}
        <HeaderButton label="Chats" onClick={() => setPanelOpen(true)}>
          <MessagesSquare size={16} strokeWidth={1.75} aria-hidden />
        </HeaderButton>
        <div className="min-w-0 flex-1 px-1">
          <h1
            title={activeTitle ?? doc.fileName}
            className="truncate text-sm font-medium text-neutral-950"
          >
            {activeTitle ?? (activeId ? "Chat" : "New chat")}
          </h1>
          {!docked && <p className="truncate text-xs text-neutral-500">{doc.fileName}</p>}
        </div>
        {(activeId || messages.length > 0) && (
          <HeaderButton label="New chat" onClick={startNewChat}>
            <SquarePen size={16} strokeWidth={1.75} aria-hidden />
          </HeaderButton>
        )}
        {!docked && (
          <button
            type="button"
            onClick={openViewer}
            className="h-8 shrink-0 cursor-pointer rounded-lg border border-neutral-200 px-3 text-xs font-medium text-neutral-950 transition-colors duration-150 hover:bg-neutral-50"
          >
            View document
          </button>
        )}
        <div className="ml-1">
          <UserMenu />
        </div>
      </header>

      <AnimatePresence>
        {panelOpen && (
          <ConversationPanel
            documentId={doc.id}
            activeId={activeId}
            disabled={isStreaming}
            onSelect={(id) => {
              if (id === activeId) setPanelOpen(false);
              else void openConversation(id);
            }}
            onNew={startNewChat}
            onDeleted={(id) => {
              if (id === activeId) startNewChat();
            }}
            onClose={() => setPanelOpen(false)}
          />
        )}
      </AnimatePresence>

      <div className="min-h-0 flex-1 overflow-y-auto scroll-smooth px-4 pt-6 sm:px-6">
        {loadingConversation ? (
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4" aria-busy="true">
            <div className="skeleton ml-auto h-10 w-1/2" />
            <div className="skeleton h-24 w-5/6" />
            <div className="skeleton ml-auto h-10 w-2/5" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex min-h-full flex-col items-center justify-center pb-6 text-center">
            <CrystalOrb tone="light-bg" size={120} className="mb-6" />
            <h2 className="text-lg font-semibold tracking-tight text-neutral-950">
              Ask anything about this document
            </h2>
            <div className="mt-6 flex flex-wrap justify-center gap-2">
              {suggestions.map((s) => (
                <motion.button
                  key={s}
                  whileTap={{ scale: 0.98 }}
                  transition={{ duration: 0.15 }}
                  onClick={() => sendMessage(s)}
                  className="cursor-pointer rounded-full border border-neutral-200 bg-white px-4 py-2 text-sm text-neutral-600 transition-colors duration-150 hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-950"
                >
                  {s}
                </motion.button>
              ))}
            </div>
          </div>
        ) : (
          <MessageList
            messages={messages}
            fileName={doc.fileName}
            foundPages={foundPages}
            onCite={cite}
            onShow={show}
          />
        )}

        {(error ?? loadError) && (
          <div
            role="alert"
            className="mx-auto mt-2 max-w-2xl rounded-lg border border-danger/20 bg-danger/5 px-3 py-2 text-sm text-danger"
          >
            {error ?? loadError}
          </div>
        )}
      </div>

      <div className="shrink-0 px-4 py-3 sm:px-6">
        <ChatInput onSend={sendMessage} disabled={isStreaming || loadingConversation} />
      </div>
    </section>
  );

  return (
    // Cancels the padding of the app layout, so the panes reach the edges.
    <div className="-m-4 h-dvh sm:-m-8">
      <SplitView
        left={
          docked ? (
            <DocumentViewer
              doc={doc}
              target={target}
              onPageFound={correctPage}
              leading={<BackButton />}
              trailing={
                <ViewerButton label="Hide document" onClick={closeViewer}>
                  <PanelLeftClose size={16} strokeWidth={1.75} aria-hidden />
                </ViewerButton>
              }
            />
          ) : null
        }
        right={chat}
      />
      <AnimatePresence>
        {!isDesktop && sheetOpen && (
          <ViewerSheet onClose={closeViewer}>
            <DocumentViewer
              doc={doc}
              target={target}
              onPageFound={correctPage}
              trailing={
                <ViewerButton label="Close document" onClick={closeViewer}>
                  <X size={16} strokeWidth={1.75} aria-hidden />
                </ViewerButton>
              }
            />
          </ViewerSheet>
        )}
      </AnimatePresence>
    </div>
  );
}
