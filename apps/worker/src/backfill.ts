import { chunkEmbeddingText, type EmbeddingProvider } from "@docmind/ai-rag";
import { Document, DocumentChunk, type VectorStore } from "@docmind/core";
import { DOCUMENT_STATUS } from "@docmind/shared";
import { chunkPoints } from "./indexer.js";
import type { Logger } from "./logger.js";

export interface BackfillDeps {
  vectors: VectorStore;
  embedder: EmbeddingProvider;
  logger: Logger;
  batchSize?: number;
}

export interface BackfillResult {
  checked: number;
  indexed: number;
  failed: number;
}

/**
 * Fills a new, empty collection from the chunks already in MongoDB, for documents that were indexed
 * into an earlier collection (for example the dense-only one from before hybrid search). It runs at
 * start-up and does nothing once every document is in the collection. Nothing is re-parsed and the
 * document's version and status do not change, so it stays usable throughout.
 */
export function createBackfill({ vectors, embedder, logger, batchSize = 16 }: BackfillDeps) {
  return async function backfill(): Promise<BackfillResult> {
    const result: BackfillResult = { checked: 0, indexed: 0, failed: 0 };
    const docs = await Document.find(
      { status: DOCUMENT_STATUS.INDEXED, activeIngestionVersion: { $ne: null } },
      { _id: 1, userId: 1, activeIngestionVersion: 1 },
    ).lean();

    for (const doc of docs) {
      result.checked += 1;
      const documentId = String(doc._id);
      const userId = String(doc.userId);
      const version = doc.activeIngestionVersion as number;
      const log = logger.child({ documentId, version });
      try {
        const chunks = await DocumentChunk.find({ documentId, ingestionVersion: version })
          .sort({ chunkIndex: 1 })
          .lean();
        if (chunks.length === 0) continue;
        if ((await vectors.countVersion(userId, documentId, version)) === chunks.length) continue;

        for (let i = 0; i < chunks.length; i += batchSize) {
          // A newer version or a delete takes over; this one must not write stale entries.
          const current = await Document.findById(documentId, {
            activeIngestionVersion: 1,
            status: 1,
          });
          if (
            current?.status !== DOCUMENT_STATUS.INDEXED ||
            current.activeIngestionVersion !== version
          ) {
            log.info("document changed during backfill; skipped");
            break;
          }
          const batch = chunks.slice(i, i + batchSize);
          const embeddings = await embedder.embedDocuments(batch.map(chunkEmbeddingText));
          await vectors.upsert(chunkPoints(batch, embeddings, { userId, documentId, version }));
          if (i + batchSize >= chunks.length) {
            result.indexed += 1;
            log.info({ chunkCount: chunks.length }, "document added to the collection");
          }
        }
      } catch (err) {
        result.failed += 1;
        log.error({ err }, "backfill failed for a document; it will be tried again on restart");
      }
    }

    if (result.indexed || result.failed) logger.info(result, "backfill finished");
    return result;
  };
}
