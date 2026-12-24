"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { Plus, Search } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useDocuments, useDocumentStats, type DocumentStats } from "@/lib/hooks/use-documents";
import { Button } from "@/components/ui/button";
import { UploadZone } from "@/components/documents/upload-zone";
import { DocumentTile } from "@/components/library/document-tile";
import { EmptyLibrary } from "@/components/library/empty-library";
import { UserMenu } from "@/components/profile/user-menu";

const GRID = "grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-8";
const number = new Intl.NumberFormat("en-US");

const plural = (n: number, word: string) => `${number.format(n)} ${word}${n === 1 ? "" : "s"}`;

function StatsLine({ stats }: { stats: DocumentStats | undefined }) {
  if (!stats) return <div className="skeleton mt-2 h-4 w-64" />;
  return (
    <p className="mt-2 text-sm text-neutral-500">
      {[
        plural(stats.documents, "document"),
        plural(stats.pagesIndexed, "page"),
        plural(stats.chunks, "chunk"),
      ].join(" · ")}
    </p>
  );
}

export default function LibraryPage() {
  const { data: documents, isLoading } = useDocuments();
  const { data: stats } = useDocumentStats();
  const queryClient = useQueryClient();
  const [showUpload, setShowUpload] = useState(false);
  const [query, setQuery] = useState("");
  const search = useDeferredValue(query.trim().toLowerCase());

  // Page and chunk totals change when a document finishes indexing, which the list poll notices first.
  const indexedCount = documents?.filter((d) => d.status === "INDEXED").length;
  const lastIndexedCount = useRef(indexedCount);
  useEffect(() => {
    if (lastIndexedCount.current !== undefined && indexedCount !== lastIndexedCount.current) {
      queryClient.invalidateQueries({ queryKey: ["documents", "stats"], exact: true });
    }
    lastIndexedCount.current = indexedCount;
  }, [indexedCount, queryClient]);

  const visible = useMemo(
    () =>
      search ? documents?.filter((d) => d.fileName.toLowerCase().includes(search)) : documents,
    [documents, search],
  );
  const isEmpty = !isLoading && (documents?.length ?? 0) === 0;

  return (
    <div className="mx-auto max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-neutral-950">Library</h1>
          <StatsLine stats={stats} />
        </div>
        <div className="flex w-full items-center gap-3 sm:w-auto">
          {!isEmpty && (
            <>
              <label className="relative flex-1 sm:w-64 sm:flex-none">
                <span className="sr-only">Search documents by name</span>
                <Search
                  size={16}
                  strokeWidth={1.75}
                  className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-neutral-400"
                  aria-hidden
                />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search by name"
                  className="h-10 w-full rounded-lg border border-neutral-200 bg-white pr-3 pl-9 text-sm text-neutral-950 transition-colors duration-150 outline-none placeholder:text-neutral-400 focus:border-neutral-950"
                />
              </label>
              <Button onClick={() => setShowUpload(true)}>
                <Plus size={16} strokeWidth={2} aria-hidden />
                Upload
              </Button>
            </>
          )}
          <div className="ml-auto sm:ml-2">
            <UserMenu />
          </div>
        </div>
      </div>

      {isLoading ? (
        <div className={`mt-10 ${GRID}`} aria-busy="true">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i}>
              <div className="skeleton aspect-[1/1.414]" style={{ borderRadius: 0 }} />
              <div className="skeleton mt-3 h-4 w-3/4" />
              <div className="skeleton mt-1.5 h-3 w-1/2" />
            </div>
          ))}
        </div>
      ) : isEmpty ? (
        <EmptyLibrary onUpload={() => setShowUpload(true)} />
      ) : visible && visible.length > 0 ? (
        <ul className={`mt-10 ${GRID}`}>
          {visible.map((doc, i) => (
            <motion.li
              key={doc.id}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, delay: Math.min(i, 12) * 0.04, ease: "easeOut" }}
            >
              <DocumentTile doc={doc} />
            </motion.li>
          ))}
        </ul>
      ) : (
        <p className="mt-16 text-center text-sm text-neutral-500">
          No documents match &ldquo;{query.trim()}&rdquo;.
        </p>
      )}

      {showUpload && <UploadZone onClose={() => setShowUpload(false)} />}
    </div>
  );
}
