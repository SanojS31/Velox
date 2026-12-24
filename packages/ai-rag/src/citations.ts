import { NO_ANSWER_TEXT, type ChatEvent, type Citation, type CitationGroup } from "@docmind/shared";
import { NOT_FOUND } from "./prompt.js";
import type { RetrievedChunk } from "./retriever.js";

const MIN_QUOTE_CHARS = 4;
/** A quote longer than this is missing its closing brackets. */
const MAX_QUOTE_CHARS = 800;

// The marker the prompt asks for is [[n|"quote"]], but models also group several in one pair of
// brackets, drop a bracket or a closing quote, or use curly quotes. All of those are accepted: what
// matters is whether the quote is in the source.
const QUOTE = '["“”]';
const NUMBERS = String.raw`\d{1,3}(?:\s*[,;&]\s*\d{1,3})*`;
const PARTIAL_NUMBERS = String.raw`(?:\d{1,3}\s*(?:[,;&]\s*\d{1,3}\s*)*(?:[,;&]\s*|\|\s*)?)?`;
const SEPARATOR = String.raw`\s*(?:[,;|&]|and)?\s*`;

const MARKER_OPEN = new RegExp(
  String.raw`^\[(?:\[\s*(${NUMBERS})\s*\||\s*(${NUMBERS})\s*\|(?=\s*${QUOTE}))\s*`,
);
const DOUBLE_OPEN = new RegExp(String.raw`^\[\[\s*${NUMBERS}\s*\|`);
const MARKER_OPEN_PARTIAL = new RegExp(String.raw`^\[{1,2}\s*${PARTIAL_NUMBERS}$`);
/** From the end of one quote to the start of the next one in the same group. */
const NEXT_ENTRY = new RegExp(
  String.raw`^(?:${QUOTE}?\s*\]${SEPARATOR}\[{1,2}\s*(${NUMBERS})\s*\||(?:${QUOTE}\s*\]?|\])${SEPARATOR}\[{0,2}\s*(${NUMBERS})\s*\|(?=\s*${QUOTE}))\s*`,
);
const NEXT_ENTRY_PARTIAL = new RegExp(
  String.raw`^(?:${QUOTE}\s*\]?|\])\s*(?:[,;|&]|an?|and)?\s*\[{0,2}\s*${PARTIAL_NUMBERS}$`,
);
const QUOTE_THEN_CLOSE = /^["“”]\s*\]\s?\]/;
const QUOTE_THEN_BRACKET = /^["“”]\s*\]/;
const BARE_NUMBER = /^(?:\[(\d{1,3})\]|\[\[\s*(\d{1,3})\s*\]\])/;
const BARE_NUMBER_PARTIAL = /^\[\[\s*\d{1,3}\s*\]$/;

/** Reduces text to what must match for a quote to count as verbatim: the words and punctuation. */
export function normalizeQuote(text: string): string {
  return text
    .toLowerCase()
    .replace(/[|*_#`]/g, "")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐‑–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Models sometimes copy a line break in the source as the two characters "\n", as if writing a
 * JSON string. Those escapes become spaces, so the quote still matches its source and reads well.
 */
export function unescapeQuote(quote: string): string {
  return quote
    .replace(/(?:\\[nrt])+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

export function isVerbatim(quote: string, source: string): boolean {
  const needle = normalizeQuote(quote);
  return needle.length >= MIN_QUOTE_CHARS && normalizeQuote(source).includes(needle);
}

/** The page a verified quote starts on, or null for formats without pages. */
function pageOfQuote(quote: string, chunk: RetrievedChunk): number | null {
  const at = normalizeQuote(chunk.text).indexOf(normalizeQuote(quote));
  // `at` counts normalized characters and spans count raw ones, so compare in normalized length.
  const span = chunk.pageSpans?.findLast(
    ({ start }) => normalizeQuote(chunk.text.slice(0, start)).length <= at,
  );
  // Chunks indexed before spans were stored only know their first page. The retriever reports 0
  // for formats without pages.
  return span?.page ?? (chunk.pageStart > 0 ? chunk.pageStart : null);
}

export function groupCitations(citations: Citation[]): CitationGroup[] {
  const groups = new Map<string, CitationGroup>();
  for (const { documentId, chunkId, page, sectionTitle, index, quote } of citations) {
    const key = page === null ? `${documentId}:chunk:${chunkId}` : `${documentId}:page:${page}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        documentId,
        page,
        indexes: [],
        quotes: [],
        ...(sectionTitle ? { sectionTitle } : {}),
      };
      groups.set(key, group);
    }
    if (!group.indexes.includes(index)) group.indexes.push(index);
    if (!group.quotes.includes(quote)) group.quotes.push(quote);
  }
  return [...groups.values()];
}

type Token =
  | { type: "text"; text: string }
  | { type: "marker"; index: number; quote: string }
  /** A citation without a usable quote: a bare [n], or a marker cut off by the end of the stream. */
  | { type: "unquoted"; index: number; raw: string }
  /** Marker syntax that belongs to no marker. */
  | { type: "leftover"; text: string };

const numbersIn = (list: string) => list.split(/[,;&]/).map(Number);

const unquote = (text: string) =>
  text
    .trim()
    .replace(/^["“”]/, "")
    .replace(/["“”]$/, "")
    .trim();

/** Where a quote ends, and how much of the text after it belongs to the marker. */
type QuoteEnd =
  | { type: "close"; at: number; length: number }
  | { type: "next"; at: number; length: number; indexes: number[] }
  /** No end in sight: the stream finished, the quote is too long, or a new marker starts. */
  | { type: "unterminated"; at: number };

/**
 * Finds the end of the quote at the start of `text`, or returns null when more text is needed to
 * tell. Brackets inside the quote are tracked, so `"as in [38]"` does not end at its own bracket.
 */
function findQuoteEnd(text: string, double: boolean, final: boolean): QuoteEnd | null {
  let depth = 0;
  for (let at = /^["“”]/.test(text) ? 1 : 0; at < text.length; at++) {
    if (at > MAX_QUOTE_CHARS) return { type: "unterminated", at };
    const char = text[at] as string;
    if (!/["“”[\]]/.test(char)) continue;
    const rest = text.slice(at);

    if (char === "[") {
      if (DOUBLE_OPEN.test(rest)) return { type: "unterminated", at };
      depth++;
      continue;
    }

    const close = QUOTE_THEN_CLOSE.exec(rest);
    if (close) return { type: "close", at, length: close[0].length };
    if (char === "]" && depth === 0 && rest.startsWith("]]")) {
      return { type: "close", at, length: 2 };
    }
    const next = NEXT_ENTRY.exec(rest);
    if (next) {
      const indexes = numbersIn((next[1] ?? next[2]) as string);
      return { type: "next", at, length: next[0].length, indexes };
    }
    if (!final && NEXT_ENTRY_PARTIAL.test(rest)) return null;

    // One bracket closes the marker too, now that nothing else of it follows.
    const single = QUOTE_THEN_BRACKET.exec(rest)?.[0] ?? (char === "]" && !double ? "]" : null);
    if (single && depth === 0) return { type: "close", at, length: single.length };
    if (char === "]" && depth > 0) depth--;
  }
  return final ? { type: "unterminated", at: text.length } : null;
}

/** Splits streamed text into plain text and markers, keeping back only an unfinished marker. */
class MarkerParser {
  private buffer = "";
  /** Brackets open in the plain text, to tell the "]]" of a matrix from that of a broken marker. */
  private depth = 0;
  private afterMarker = false;

  push(text: string): Token[] {
    this.buffer += text;
    return this.read(false);
  }

  flush(): Token[] {
    return this.read(true);
  }

  private read(final: boolean): Token[] {
    const tokens: Token[] = [];
    const take = (length: number) => {
      const taken = this.buffer.slice(0, length);
      this.buffer = this.buffer.slice(length);
      return taken;
    };

    while (this.buffer) {
      const at = this.buffer.search(/[[\]]/);
      if (at !== 0) {
        this.afterMarker = false;
        tokens.push({ type: "text", text: take(at < 0 ? this.buffer.length : at) });
        continue;
      }

      if (this.buffer[0] === "]") {
        if (this.depth > 0) {
          this.depth--;
          tokens.push({ type: "text", text: take(1) });
          continue;
        }
        const run = (/^\]+/.exec(this.buffer) as RegExpExecArray)[0].length;
        if (run === this.buffer.length && !final) break;
        tokens.push({ type: run > 1 || this.afterMarker ? "leftover" : "text", text: take(run) });
        continue;
      }

      const open = MARKER_OPEN.exec(this.buffer);
      if (open) {
        const marker = this.readMarker(open, final);
        if (!marker) break;
        this.afterMarker = true;
        tokens.push(...marker);
        continue;
      }

      const bare = BARE_NUMBER.exec(this.buffer);
      if (bare) {
        const index = Number(bare[1] ?? bare[2]);
        take(bare[0].length);
        tokens.push({ type: "unquoted", index, raw: `[${index}]` });
        continue;
      }

      if (MARKER_OPEN_PARTIAL.test(this.buffer) || BARE_NUMBER_PARTIAL.test(this.buffer)) {
        if (!final) break;
        if (/^\[\[|\|/.test(this.buffer)) {
          tokens.push({ type: "leftover", text: take(this.buffer.length) });
          continue;
        }
      }
      this.depth++;
      tokens.push({ type: "text", text: take(1) });
    }
    return tokens;
  }

  /** Reads every n|"quote" pair of the marker at the start of the buffer; null if it is unfinished. */
  private readMarker(open: RegExpExecArray, final: boolean): Token[] | null {
    const double = open[1] !== undefined;
    const tokens: Token[] = [];
    let indexes = numbersIn((open[1] ?? open[2]) as string);
    let start = open[0].length;

    for (;;) {
      const text = this.buffer.slice(start);
      const end = findQuoteEnd(text, double, final);
      if (!end) return null;

      let { at } = end;
      let length = end.type === "unterminated" ? 0 : end.length;
      if (end.type === "unterminated") {
        // An unbalanced bracket in the quote can hide the real end.
        const hidden = text.slice(0, at).indexOf("]]");
        if (hidden < 0) {
          if (final && at === text.length) {
            this.buffer = "";
            tokens.push(...indexes.map((index): Token => ({ type: "unquoted", index, raw: "" })));
          } else {
            // Never closed: give the text back rather than swallow the rest of the answer.
            tokens.push({ type: "leftover", text: this.buffer.slice(0, start) });
            this.buffer = text.replace(/^["“”]/, "");
          }
          return tokens;
        }
        at = hidden;
        length = 2;
      }

      const quote = unquote(text.slice(0, at));
      tokens.push(...indexes.map((index): Token => ({ type: "marker", index, quote })));
      start += at + length;
      if (end.type !== "next") {
        this.buffer = this.buffer.slice(start);
        return tokens;
      }
      indexes = end.indexes;
    }
  }
}

export interface DroppedQuote {
  index: number;
  quote: string;
}

export interface CitationStreamOptions {
  /** The passages in the order they were numbered in the prompt. */
  chunks: RetrievedChunk[];
  documentId: string;
  onDropped?: (dropped: DroppedQuote) => void;
  /** Called with marker syntax that was removed because it belongs to no marker. */
  onLeftover?: (text: string) => void;
}

/**
 * Turns raw model output into chat events: `[[n|"quote"]]` becomes `[n]` plus a `citation` event
 * when the quote really is in source n, and disappears when it is not. No `[[`, `]]` or `[n|"` ever
 * reaches the answer: broken markers are removed, and brackets that are content, such as a matrix,
 * are spaced out to `[ [`.
 */
export async function* streamWithCitations(
  stream: AsyncIterable<string>,
  { chunks, documentId, onDropped, onLeftover }: CitationStreamOptions,
): AsyncGenerator<ChatEvent, void, unknown> {
  const parser = new MarkerParser();
  const citations: Citation[] = [];
  let shown = "";
  // Trailing whitespace waits for the next text, so a dropped marker leaves no gap behind.
  let space = "";
  let justDropped = false;
  // Removing a marker joins the text around it, which must not form a new "[n|" by accident.
  let joined = false;

  const write = (text: string): ChatEvent[] => {
    if (joined) {
      joined = /\[[\s\d]*$/.test(shown + space);
      if (joined) text = text.replace(/^[\s\d|]+/, (start) => start.replaceAll("|", ""));
    }
    if (!text) return [];
    if (justDropped && /^[\s.,;:!?)]/.test(text)) space = "";
    justDropped = false;
    if (!space && /^[[\]]/.test(text) && shown.endsWith(text[0] as string)) space = " ";
    const full = space + text;
    const visible = full.trimEnd();
    space = full.slice(visible.length);
    if (!visible) return [];
    shown += visible;
    return [{ type: "chunk", text: visible }];
  };

  const drop = (index: number, quote: string) => {
    justDropped = joined = true;
    onDropped?.({ index, quote });
  };

  const handle = (token: Token): ChatEvent[] => {
    if (token.type === "text") return write(token.text);

    if (token.type === "leftover") {
      justDropped = joined = true;
      onLeftover?.(token.text);
      return [];
    }

    if (token.type === "unquoted") {
      // "items[1]" is content, and so is a number that no source has.
      const isContent = !chunks[token.index - 1] || (!space && /\w$/.test(shown));
      if (isContent) return write(token.raw);
      drop(token.index, "");
      return [];
    }

    const chunk = chunks[token.index - 1];
    const quote = unescapeQuote(token.quote);
    if (!chunk || !isVerbatim(quote, chunk.text)) {
      drop(token.index, token.quote);
      return [];
    }
    const citation: Citation = {
      index: token.index,
      chunkId: chunk.chunkId,
      documentId,
      page: pageOfQuote(quote, chunk),
      ...(chunk.sectionTitle ? { sectionTitle: chunk.sectionTitle } : {}),
      quote,
    };
    citations.push(citation);
    return [{ type: "citation", ...citation }, ...write(`[${token.index}]`)];
  };

  let started = false;
  let head = "";
  for await (let text of stream) {
    if (!started) {
      head = (head + text).trimStart();
      if (head.startsWith(NOT_FOUND)) break;
      if (NOT_FOUND.startsWith(head)) continue;
      started = true;
      text = head;
    }
    for (const token of parser.push(text)) yield* handle(token);
  }
  if (started) for (const token of parser.flush()) yield* handle(token);

  if (citations.length === 0) {
    yield { type: shown ? "replace" : "chunk", text: NO_ANSWER_TEXT };
  }
  yield { type: "done", citations: groupCitations(citations) };
}
