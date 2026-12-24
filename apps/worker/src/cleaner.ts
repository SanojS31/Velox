import {
  ChatMessage,
  Conversation,
  Document,
  DocumentChunk,
  IngestionRun,
  type VectorStore,
  type Storage,
} from "@docmind/core";
import type { CleanupJobData } from "@docmind/shared";
import type { Logger } from "./logger.js";

export interface CleanerDeps {
  vectors: VectorStore;
  storage: Storage;
  logger: Logger;
}

export function createCleaner({ vectors, storage, logger }: CleanerDeps) {
  return async function clean(job: { data: CleanupJobData }): Promise<{ status: "cleaned" }> {
    const { documentId, userId, storageKey } = job.data;
    const log = logger.child({ documentId });

    try {
      await vectors.deleteDocument(userId, documentId);
    } catch (err) {
      log.warn({ err }, "qdrant cleanup failed");
    }

    try {
      await storage.delete(storageKey);
    } catch (err) {
      log.warn({ err }, "storage cleanup failed");
    }

    await DocumentChunk.deleteMany({ documentId });
    await IngestionRun.deleteMany({ documentId });
    await ChatMessage.deleteMany({ documentId });
    await Conversation.deleteMany({ documentId });
    await Document.deleteOne({ _id: documentId, userId });

    log.info("document cleaned up");
    return { status: "cleaned" };
  };
}
