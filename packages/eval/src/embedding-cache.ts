import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { EmbeddingProvider } from "@docmind/ai-rag";

type Kind = "document" | "query";

function encode(vector: readonly number[]): string {
  return Buffer.from(new Float32Array(vector).buffer).toString("base64");
}

function decode(value: string): number[] {
  const bytes = Buffer.from(value, "base64");
  return Array.from(
    new Float32Array(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength / Float32Array.BYTES_PER_ELEMENT,
    ),
  );
}

export interface CachedEmbedder extends EmbeddingProvider {
  /** Calls that reached the real provider, counted in texts. */
  readonly misses: () => number;
  readonly hits: () => number;
  save(): void;
}

/**
 * Wraps an embedder with a file cache, so a second run of the evaluation makes no embedding
 * calls and every run compares on exactly the same vectors. Entries are keyed by model,
 * dimensions, task (document or query) and text.
 */
export function createCachedEmbedder(
  inner: EmbeddingProvider,
  file: string,
  batchSize = 16,
): CachedEmbedder {
  const entries: Record<string, string> = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as { entries: Record<string, string> }).entries
    : {};
  let hits = 0;
  let misses = 0;
  let dirty = false;

  const keyOf = (kind: Kind, text: string) =>
    createHash("sha256")
      .update(`${inner.model}\0${inner.dimensions}\0${kind}\0${text}`)
      .digest("hex");

  async function embed(kind: Kind, texts: string[]): Promise<number[][]> {
    const keys = texts.map((t) => keyOf(kind, t));
    const missing = [...new Set(keys.filter((k) => !(k in entries)))];
    hits += keys.length - missing.length;
    // Small batches, each saved as soon as it succeeds, so a run stopped by a rate limit resumes
    // where it stopped instead of starting over.
    for (let i = 0; i < missing.length; i += batchSize) {
      const batch = missing.slice(i, i + batchSize);
      const batchTexts = batch.map((k) => texts[keys.indexOf(k)] as string);
      const vectors =
        kind === "query"
          ? await Promise.all(batchTexts.map((t) => inner.embedQuery(t)))
          : await inner.embedDocuments(batchTexts);
      batch.forEach((k, n) => (entries[k] = encode(vectors[n] as number[])));
      misses += batch.length;
      dirty = true;
      save();
    }
    return keys.map((k) => decode(entries[k] as string));
  }

  function save(): void {
    if (!dirty) return;
    mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.tmp`;
    writeFileSync(temp, JSON.stringify({ version: 1, entries }));
    renameSync(temp, file);
    dirty = false;
  }

  return {
    model: inner.model,
    dimensions: inner.dimensions,
    embedDocuments: (texts) => embed("document", texts),
    embedQuery: async (text) => (await embed("query", [text]))[0] as number[],
    misses: () => misses,
    hits: () => hits,
    save,
  };
}
