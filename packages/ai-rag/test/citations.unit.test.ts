import { describe, expect, it, vi } from "vitest";
import { NO_ANSWER_TEXT, type ChatEvent, type Citation } from "@docmind/shared";
import {
  groupCitations,
  isVerbatim,
  normalizeQuote,
  unescapeQuote,
  streamWithCitations,
} from "../src/citations.js";
import { chunkBlocks } from "../src/chunker.js";
import type { RetrievedChunk } from "../src/retriever.js";

const chunk = (
  over: Partial<RetrievedChunk> & { chunkId: string; text: string },
): RetrievedChunk => ({
  chunkIndex: 0,
  pageStart: 1,
  pageEnd: 1,
  score: 0.9,
  ...over,
});

const chunks = [
  chunk({ chunkId: "c1", text: "The capital of France is **Paris**.\nIt lies on the Seine." }),
  chunk({
    chunkId: "c2",
    text: "France is in Western Europe. Its population is 68 million.",
    pageStart: 2,
    pageEnd: 3,
    sectionTitle: "Geography",
  }),
];

const CAPITAL = '[[1|"The capital of France is Paris"]]';

async function run(parts: string[], over: Partial<Parameters<typeof streamWithCitations>[1]> = {}) {
  const stream = (async function* () {
    yield* parts;
  })();
  const events: ChatEvent[] = [];
  for await (const event of streamWithCitations(stream, { chunks, documentId: "doc1", ...over })) {
    events.push(event);
  }
  const citations = events.filter((e) => e.type === "citation");
  const done = events.at(-1)!;
  return {
    events,
    citations,
    groups: done.type === "done" ? done.citations : undefined,
    text: events.reduce(
      (text, e) => (e.type === "chunk" ? text + e.text : e.type === "replace" ? e.text : text),
      "",
    ),
  };
}

describe("normalizeQuote", () => {
  it("ignores case, whitespace, markdown and typographic quotes", () => {
    expect(normalizeQuote("  The | **Total**\n_is_  `5`# ")).toBe("the total is 5");
    expect(normalizeQuote("it’s “so”")).toBe('it\'s "so"');
  });

  it("turns line breaks a model wrote as \\n into spaces", () => {
    expect(unescapeQuote("HTL-115 Pipe wrench\\n\\nUnit price: Rs 2,505")).toBe(
      "HTL-115 Pipe wrench Unit price: Rs 2,505",
    );
    expect(unescapeQuote("a \\r\\n b\\tc")).toBe("a b c");
    expect(unescapeQuote("no escapes here")).toBe("no escapes here");
  });

  it("rejects quotes that are too short to prove anything", () => {
    expect(isVerbatim("is", "this is it")).toBe(false);
    expect(isVerbatim("****", "****")).toBe(false);
    expect(isVerbatim("this is", "This is it")).toBe(true);
  });
});

describe("streamWithCitations", () => {
  it("replaces a verified marker with [n] and emits the citation just before it", async () => {
    const { events, text } = await run([`Paris is the capital ${CAPITAL}.`]);

    expect(text).toBe("Paris is the capital [1].");
    expect(events.map((e) => e.type)).toEqual(["chunk", "citation", "chunk", "chunk", "done"]);
    expect(events[1]).toEqual({
      type: "citation",
      index: 1,
      chunkId: "c1",
      documentId: "doc1",
      page: 1,
      quote: "The capital of France is Paris",
    });
  });

  it("accepts a quote whose line break the model wrote as \\n, and stores it cleaned", async () => {
    const { text, citations } = await run([
      'It is Paris [[1|"The capital of France is Paris.\\nIt lies on the Seine"]].',
    ]);
    expect(text).toBe("It is Paris [1].");
    expect(citations.map((c) => c.quote)).toEqual([
      "The capital of France is Paris. It lies on the Seine",
    ]);
  });

  it("gives the same result wherever the stream is cut", async () => {
    const full = `Paris is the capital ${CAPITAL}. It is in Europe [[2|"in Western Europe"]], see items[0].`;
    const expected = "Paris is the capital [1]. It is in Europe [2], see items[0].";

    for (let cut = 1; cut < full.length; cut++) {
      const { text, citations } = await run([full.slice(0, cut), full.slice(cut)]);
      expect(text).toBe(expected);
      expect(citations).toHaveLength(2);
    }
    const { text, citations } = await run([...full]);
    expect(text).toBe(expected);
    expect(citations).toHaveLength(2);
  });

  it("holds back only the marker, never the text around it", async () => {
    const seen: string[] = [];
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const stream = (async function* () {
      yield "Paris is the capital [[1|";
      await gate;
      yield '"The capital of France is Paris"]].';
    })();
    const events = streamWithCitations(stream, { chunks, documentId: "doc1" });

    const first = await events.next();
    expect(first.value).toEqual({ type: "chunk", text: "Paris is the capital" });
    release();
    for await (const e of events) if (e.type === "chunk") seen.push(e.text);
    expect(seen.join("")).toBe(" [1].");
  });

  it("drops a fabricated quote together with its number, and reports it", async () => {
    const onDropped = vi.fn();
    const { text, citations, groups } = await run(
      [
        `Paris is the capital ${CAPITAL}. It was founded in 250 BC [[1|"founded in 250 BC by the Parisii"]].`,
      ],
      { onDropped },
    );

    expect(text).toBe("Paris is the capital [1]. It was founded in 250 BC.");
    expect(citations).toHaveLength(1);
    expect(groups).toHaveLength(1);
    expect(onDropped).toHaveBeenCalledExactlyOnceWith({
      index: 1,
      quote: "founded in 250 BC by the Parisii",
    });
  });

  it("drops a real quote attributed to the wrong or a missing source", async () => {
    const { text, citations } = await run([
      `A ${CAPITAL} B [[2|"The capital of France is Paris"]] C [[9|"The capital of France is Paris"]]`,
    ]);
    expect(text).toBe("A [1] B C");
    expect(citations).toHaveLength(1);
  });

  it("drops a bare [n], because it has no quote to check", async () => {
    const { text } = await run([`One ${CAPITAL}. Two [2]. Three [12], items[1].`]);
    expect(text).toBe("One [1]. Two. Three [12], items[1].");
  });

  it("drops a marker that the end of the stream cuts off", async () => {
    const { text, citations } = await run([`One ${CAPITAL}. Two [[2|"in Western`]);
    expect(text).toBe("One [1]. Two");
    expect(citations).toHaveLength(1);
  });

  it("keeps the rest of the answer when a marker is never closed", async () => {
    const rest = "word ".repeat(300);
    const { text } = await run([`One ${CAPITAL}. Two [[2|"${rest}end`]);
    expect(text).toContain("One [1]. Two");
    expect(text.endsWith("word end")).toBe(true);
  });

  it("keeps brackets that are content, spaced so they cannot be taken for a marker", async () => {
    const { text } = await run([`${CAPITAL} The matrix is [[`, `10, 20], [30, 40]].`]);
    expect(text).toBe("[1] The matrix is [ [10, 20], [30, 40] ].");
  });

  it("replies with the fixed text for NOT_FOUND, without leaking the token", async () => {
    for (const parts of [
      ["NOT_FOUND"],
      [" NOT", "_FOU", "ND\n"],
      ["NOT_FOUND. The sources say nothing."],
    ]) {
      const { events } = await run(parts);
      expect(events).toEqual([
        { type: "chunk", text: NO_ANSWER_TEXT },
        { type: "done", citations: [] },
      ]);
    }
  });

  it("does not mistake an ordinary answer for NOT_FOUND", async () => {
    const { text } = await run(["N", "O", `, Paris is ${CAPITAL}`]);
    expect(text).toBe("NO, Paris is [1]");
  });

  it("replaces an already streamed answer when none of its quotes verify", async () => {
    const { events, text, groups } = await run([
      'Lyon is the capital [[1|"The capital is Lyon"]].',
    ]);
    expect(events.map((e) => e.type)).toEqual(["chunk", "chunk", "replace", "done"]);
    expect(text).toBe(NO_ANSWER_TEXT);
    expect(groups).toEqual([]);
  });

  it("replies with the fixed text when the model says nothing at all", async () => {
    expect((await run([])).text).toBe(NO_ANSWER_TEXT);
  });

  it("groups quotes by page in order of first appearance", async () => {
    const { groups } = await run([
      `A [[2|"in Western Europe"]] B ${CAPITAL} C [[2|"population is 68 million"]] D [[2|"in Western Europe"]]`,
    ]);
    expect(groups).toEqual([
      {
        documentId: "doc1",
        page: 2,
        sectionTitle: "Geography",
        indexes: [2],
        quotes: ["in Western Europe", "population is 68 million"],
      },
      { documentId: "doc1", page: 1, indexes: [1], quotes: ["The capital of France is Paris"] },
    ]);
  });

  it("reports page null for formats without pages and keeps their passages apart", async () => {
    const unpaged = chunks.map((c) => ({ ...c, pageStart: 0, pageEnd: 0 }));
    const { citations, groups } = await run([`A ${CAPITAL} B [[2|"in Western Europe"]]`], {
      chunks: unpaged,
    });
    expect(citations.map((c) => c.type === "citation" && c.page)).toEqual([null, null]);
    expect(groups?.map((g) => [g.page, g.indexes])).toEqual([
      [null, [1]],
      [null, [2]],
    ]);
  });
});

describe("the page of a citation", () => {
  // Markdown and double spaces make raw offsets differ from those in the normalized text.
  const [draft] = chunkBlocks([
    { type: "heading", text: "**Refund**  __policy__", level: 1, page: 4 },
    { type: "paragraph", text: "Refunds are **always**   paid within 14 days.", page: 4 },
    { type: "paragraph", text: "Shipping costs are *never* refunded.", page: 5 },
    { type: "table", text: "Region | Days\nEurope | 3", page: 6 },
  ]);
  const { pageSpans, ...old } = {
    ...chunk({ chunkId: "c1", text: draft!.text, pageStart: 4, pageEnd: 6 }),
    pageSpans: draft!.pageSpans,
  };

  const pageOf = async (quote: string, source: RetrievedChunk = { ...old, pageSpans }) => {
    const { citations, groups } = await run([`A [[1|"${quote}"]]`], { chunks: [source] });
    expect(citations).toHaveLength(1);
    const [citation] = citations;
    expect(groups?.[0]?.page).toBe(citation?.type === "citation" && citation.page);
    return groups?.[0]?.page;
  };

  it("is the start page for a quote on the start page", async () => {
    expect(await pageOf("Refund policy")).toBe(4);
    expect(await pageOf("paid within 14 days.")).toBe(4);
  });

  it("is the next page for a quote on the next page, from its first word on", async () => {
    expect(await pageOf("Shipping costs are never")).toBe(5);
    expect(await pageOf("refunded.")).toBe(5);
    expect(await pageOf("Region | Days")).toBe(6);
    expect(await pageOf("Europe | 3")).toBe(6);
  });

  it("is the page a quote starts on when it crosses the boundary", async () => {
    expect(await pageOf("within 14 days. Shipping costs")).toBe(4);
    expect(await pageOf("never refunded. Region")).toBe(5);
  });

  it("is the start page for an old chunk without spans", async () => {
    expect(await pageOf("Shipping costs are never", old)).toBe(4);
    expect(await pageOf("Shipping costs are never", { ...old, pageSpans: [] })).toBe(4);
  });
});

/** Anything that looks like a piece of a marker. */
const FRAGMENT = /\[\[|\]\]|\[\s*\d+\s*\|\s*["“”]/;

describe("marker forms", () => {
  const A = "The capital of France is Paris";
  const B = "in Western Europe";
  const both = [
    [1, A],
    [2, B],
  ];

  const forms: [name: string, marker: string, shown: string, expected: unknown[][]][] = [
    ["one marker", `[[1|"${A}"]]`, "[1]", [[1, A]]],
    ["adjacent markers", `[[1|"${A}"]][[2|"${B}"]]`, "[1][2]", both],
    ["two in one outer bracket", `[[1|"${A}"], [2|"${B}"]]`, "[1][2]", both],
    ["separated by a pipe", `[[1|"${A}"]|[2|"${B}"]]`, "[1][2]", both],
    ["separated by a semicolon", `[[1|"${A}"]; [2|"${B}"]]`, "[1][2]", both],
    ["separated by nothing", `[[1|"${A}"][2|"${B}"]]`, "[1][2]", both],
    ["separated by a word", `[[1|"${A}"] and [2|"${B}"]]`, "[1][2]", both],
    ["second without its bracket", `[[1|"${A}"], 2|"${B}"]]`, "[1][2]", both],
    ["no inner brackets", `[[1|"${A}", 2|"${B}"]]`, "[1][2]", both],
    ["inner double brackets", `[[1|"${A}"], [[2|"${B}"]]]`, "[1][2]", both],
    ["curly quotes", `[[1|“${A}”]]`, "[1]", [[1, A]]],
    ["curly quotes in a group", `[[1|“${A}”], [2|“${B}”]]`, "[1][2]", both],
    ["no closing quote", `[[1|"${A}]]`, "[1]", [[1, A]]],
    ["no closing quotes in a group", `[[1|"${A}], [2|"${B}]]`, "[1][2]", both],
    ["no quotes", `[[1|${A}], [2|${B}]]`, "[1][2]", both],
    ["one closing bracket", `[[1|"${A}"]`, "[1]", [[1, A]]],
    ["one opening bracket", `[1|"${A}"]]`, "[1]", [[1, A]]],
    ["single brackets", `[1|"${A}"]`, "[1]", [[1, A]]],
    ["spaces everywhere", `[[ 1 | "${A}" ] , [ 2 | "${B}" ]]`, "[1][2]", both],
  ];

  it.each(forms)("reads %s, wherever the stream is cut", async (_name, marker, shown, expected) => {
    const full = `It is so ${marker}. Next ${CAPITAL}.`;
    const cuts = Array.from({ length: full.length }, (_, i) => [full.slice(0, i), full.slice(i)]);

    for (const parts of [[full], [...full], ...cuts]) {
      const { text, citations } = await run(parts);
      expect(text).toBe(`It is so ${shown}. Next [1].`);
      expect(citations.map((c) => c.type === "citation" && [c.index, c.quote])).toEqual([
        ...expected,
        [1, A],
      ]);
    }
  });

  it("checks every quote of a group on its own", async () => {
    const onDropped = vi.fn();
    const { text, citations } = await run(
      [`Yes [[1|"${A}"], [2|"made up words"], [2|"${B}"]], no [[1|"not there"], [9|"${B}"]].`],
      { onDropped },
    );
    expect(text).toBe("Yes [1][2], no.");
    expect(citations).toHaveLength(2);
    expect(onDropped.mock.calls.map(([dropped]) => dropped)).toEqual([
      { index: 2, quote: "made up words" },
      { index: 1, quote: "not there" },
      { index: 9, quote: B },
    ]);
  });

  it("gives one quote to every number in front of it", async () => {
    const { text, citations } = await run([`Yes [[1, 2|"${A}"]].`]);
    expect(text).toBe("Yes [1].");
    expect(citations).toHaveLength(1);
  });

  it("keeps brackets, pipes and numbers that belong to the quote", async () => {
    const quotes = ["models such as [38, 2, 9]", 'set to ["auto"] by default', "Sales | 12 | 14"];
    const source = [chunk({ chunkId: "c1", text: quotes.join(". ") })];
    for (const quote of quotes) {
      for (const marker of [`[[1|"${quote}"]]`, `[[1|"${quote}"], [1|"${quote}"]]`]) {
        const { text, citations } = await run([...`A ${marker}.`], { chunks: source });
        expect(text).toMatch(/^A (\[1\]){1,2}\.$/);
        for (const c of citations) expect(c.type === "citation" && c.quote).toBe(quote);
      }
    }
    const open = await run(['A [[1|"models such as [38, 2, 9]]].'], { chunks: source });
    expect(open.text).toBe("A [1].");
  });
});

describe("leftover marker syntax", () => {
  it.each([
    ["a stray closing pair", `One ${CAPITAL}. Two ]].`, "One [1]. Two."],
    ["an unfinished opening at the end", `One ${CAPITAL}. Two [[`, "One [1]. Two"],
    ["a number at the end", `One ${CAPITAL}. Two [[2`, "One [1]. Two"],
    [
      "an unfinished group at the end",
      `One [[1|"The capital of France is Paris"], [2|"in We`,
      "One [1]",
    ],
    ["a double bare number", `One ${CAPITAL}. Two [[2]].`, "One [1]. Two."],
    [
      "an unclosed marker before a good one",
      `One [[2|"words. Two ${CAPITAL}.`,
      "One words. Two [1].",
    ],
    ["brackets around a marker", `One [${CAPITAL}].`, "One [ [1] ]."],
  ])("removes %s", async (_name, full, expected) => {
    for (const parts of [[full], [...full]]) expect((await run(parts)).text).toBe(expected);
  });

  it("reports what it removed", async () => {
    const onLeftover = vi.fn();
    await run([`One ${CAPITAL}. Two ]]. Three [[2`], { onLeftover });
    expect(onLeftover.mock.calls).toEqual([["]]"], ["[[2"]]);
  });

  it("never lets a fragment through, whatever the model writes", async () => {
    const pieces = ["[", "]", "[[", "]]", "1", "2", "|", '"', "”", ", ", "; ", " ", "x[0]", "word"];
    pieces.push("[[1|", '[2|"', "The capital of France is Paris", "in Western Europe", CAPITAL);
    let seed = 1;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;

    for (let i = 0; i < 3000; i++) {
      const parts = Array.from({ length: 1 + random(14) }, () => pieces[random(pieces.length)]!);
      const { text } = await run([CAPITAL, ...parts]);
      expect(text, parts.join("")).not.toMatch(FRAGMENT);
      // Where the stream is cut must not matter either.
      expect((await run([...(CAPITAL + parts.join(""))])).text, parts.join("")).toBe(text);
    }
  });
});

describe("groupCitations", () => {
  it("merges two passages from the same page into one group", () => {
    const base: Citation = { index: 1, chunkId: "a", documentId: "d", page: 4, quote: "one two" };
    expect(
      groupCitations([base, { ...base, index: 3, chunkId: "b", quote: "three four" }]),
    ).toEqual([{ documentId: "d", page: 4, indexes: [1, 3], quotes: ["one two", "three four"] }]);
  });
});
