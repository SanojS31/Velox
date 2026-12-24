/**
 * BM25 as sparse vectors, for keyword search beside the dense embeddings.
 *
 * A chunk becomes a sparse vector whose entries are the BM25 term-frequency weights of its terms.
 * A question becomes a vector with weight 1 for each of its terms. The store multiplies matching
 * entries by each term's inverse document frequency (Qdrant does this with the `idf` modifier),
 * which together gives the BM25 score. Term ids are hashes, so no vocabulary has to be kept.
 */

export interface SparseVector {
  indices: number[];
  values: number[];
}

export interface Bm25Options {
  /** How quickly repeated terms stop adding weight. */
  k1: number;
  /** How much a long chunk is penalised. */
  b: number;
  /** The chunk length, in terms, that counts as average. Chunks are sized to about this. */
  averageLength: number;
}

export const DEFAULT_BM25_OPTIONS: Bm25Options = { k1: 1.2, b: 0.75, averageLength: 250 };

const STOP_WORDS = new Set(
  (
    "a an and are as at be been but by can could did do does for from had has have how i if in " +
    "into is it its me my no not of on or our so than that the their them then there these they " +
    "this to too was we were what when where which who whom why will with would you your"
  ).split(" "),
);

/** A run of letters and digits, possibly joined by - _ . / into one term such as vlv-103. */
const TERM = /[\p{L}\p{N}]+(?:[-_./][\p{L}\p{N}]+)*/gu;
const JOINER = /[-_./]/;

/**
 * Splits text into search terms. A joined term such as "VLV-103" or "/v2/orders" is kept whole and
 * its parts are added too, so "VLV-103" matches exactly, while "dock-to-stock" still matches
 * "dock to stock". Digit groups are joined first, so "4,060" is the term "4060".
 */
export function bm25Terms(text: string): string[] {
  const normalized = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/(\d),(?=\d{2,3}\b)/g, "$1");
  const terms: string[] = [];
  for (const match of normalized.matchAll(TERM)) {
    const term = match[0];
    if (JOINER.test(term)) {
      terms.push(term);
      for (const part of term.split(JOINER)) {
        if (part && !STOP_WORDS.has(part)) terms.push(part);
      }
    } else if (!STOP_WORDS.has(term)) {
      terms.push(term);
    }
  }
  return terms;
}

/** A stable 31-bit id for a term (FNV-1a), so the index needs no vocabulary. */
export function termId(term: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < term.length; i++) {
    hash ^= term.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 1;
}

function counts(terms: readonly string[]): Map<number, number> {
  const tally = new Map<number, number>();
  for (const term of terms) {
    const id = termId(term);
    tally.set(id, (tally.get(id) ?? 0) + 1);
  }
  return tally;
}

function toSparse(entries: Map<number, number>): SparseVector {
  const sorted = [...entries].sort((a, b) => a[0] - b[0]);
  return { indices: sorted.map(([i]) => i), values: sorted.map(([, v]) => v) };
}

/** The vector stored for a chunk: BM25 term-frequency weights, without the IDF part. */
export function bm25DocumentVector(
  text: string,
  options: Bm25Options = DEFAULT_BM25_OPTIONS,
): SparseVector {
  const terms = bm25Terms(text);
  const { k1, b, averageLength } = options;
  const lengthFactor = 1 - b + (b * terms.length) / averageLength;
  const weights = new Map<number, number>();
  for (const [id, tf] of counts(terms)) {
    weights.set(id, (tf * (k1 + 1)) / (tf + k1 * lengthFactor));
  }
  return toSparse(weights);
}

/** The vector for a question: weight 1 for each distinct term. */
export function bm25QueryVector(text: string): SparseVector {
  const ids = new Map<number, number>();
  for (const id of counts(bm25Terms(text)).keys()) ids.set(id, 1);
  return toSparse(ids);
}

/** Inverse document frequency as Qdrant computes it for the `idf` modifier. */
export function bm25Idf(documentsWithTerm: number, totalDocuments: number): number {
  return Math.log((totalDocuments - documentsWithTerm + 0.5) / (documentsWithTerm + 0.5) + 1);
}

export interface RankedId {
  id: string;
}

/**
 * Reciprocal rank fusion: merges ranked lists by summing 1 / (k + rank) for every list an item
 * appears in. It needs no score calibration between keyword and vector search, and an item that
 * both rank highly comes first. k = 60 is the value from the original paper.
 */
export function reciprocalRankFusion<T extends RankedId>(
  lists: readonly (readonly T[])[],
  k = 60,
): { item: T; score: number }[] {
  const fused = new Map<string, { item: T; score: number; best: number }>();
  for (const list of lists) {
    list.forEach((item, index) => {
      const entry = fused.get(item.id);
      const add = 1 / (k + index + 1);
      if (entry) {
        entry.score += add;
        entry.best = Math.min(entry.best, index);
      } else {
        fused.set(item.id, { item, score: add, best: index });
      }
    });
  }
  // Ties go to the item ranked higher in any list, then to the first list's order.
  return [...fused.values()]
    .sort((a, b) => b.score - a.score || a.best - b.best)
    .map(({ item, score }) => ({ item, score }));
}
