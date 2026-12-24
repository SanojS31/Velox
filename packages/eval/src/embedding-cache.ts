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
export function createCachedEmbedder(inner: EmbeddingProvider, file: string): CachedEmbedder {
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
    if (missing.length) {
      const missingTexts = missing.map((k) => texts[keys.indexOf(k)] as string);
      const vectors =
        kind === "query"
          ? [await inner.embedQuery(missingTexts[0] as string)]
          : await inner.embedDocuments(missingTexts);
      missing.forEach((k, i) => (entries[k] = encode(vectors[i] as number[])));
      misses += missing.length;
      dirty = true;
    }
    return keys.map((k) => decode(entries[k] as string));
  }

  return {
    model: inner.model,
    dimensions: inner.dimensions,
    embedDocuments: (texts) => embed("document", texts),
    embedQuery: async (text) => (await embed("query", [text]))[0] as number[],
    misses: () => misses,
    hits: () => hits,
    save() {
      if (!dirty) return;
      mkdirSync(path.dirname(file), { recursive: true });
      const temp = `${file}.tmp`;
      writeFileSync(temp, JSON.stringify({ version: 1, entries }));
      renameSync(temp, file);
      dirty = false;
    },
  };
}
