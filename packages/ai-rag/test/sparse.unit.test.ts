import { describe, expect, it } from "vitest";
import {
  bm25DocumentVector,
  bm25Idf,
  bm25QueryVector,
  bm25Terms,
  reciprocalRankFusion,
  termId,
} from "../src/sparse.js";

describe("bm25Terms", () => {
  it("keeps joined codes whole and adds their parts", () => {
    expect(bm25Terms("Order VLV-103 today")).toEqual(["order", "vlv-103", "vlv", "103", "today"]);
    expect(bm25Terms("GET /v2/orders/{orderId}")).toEqual(
      expect.arrayContaining(["get", "v2/orders", "v2", "orders", "orderid"]),
    );
  });

  it("lets a hyphenated phrase match the same words with spaces", () => {
    const query = new Set(bm25Terms("dock-to-stock target"));
    for (const term of bm25Terms("Dock to stock: goods put away")) {
      if (term !== "goods" && term !== "put" && term !== "away") expect(query).toContain(term);
    }
  });

  it("drops stop words, lowercases and joins digit groups", () => {
    expect(bm25Terms("What is the price of the Hinge? Rs 4,060 or Rs 1,00,000")).toEqual([
      "price",
      "hinge",
      "rs",
      "4060",
      "rs",
      "100000",
    ]);
  });
});

describe("BM25 vectors", () => {
  it("gives each distinct query term weight 1, with sorted unique ids", () => {
    const v = bm25QueryVector("hinge hinge price");
    expect(v.values).toEqual([1, 1]);
    expect(v.indices).toEqual([...v.indices].sort((a, b) => a - b));
    expect(new Set(v.indices)).toEqual(new Set([termId("hinge"), termId("price")]));
  });

  it("weights repeated terms more, with diminishing returns", () => {
    const once = bm25DocumentVector("valve");
    const thrice = bm25DocumentVector("valve valve valve");
    const w1 = once.values[0]!;
    const w3 = thrice.values[thrice.indices.indexOf(termId("valve"))]!;
    expect(w3).toBeGreaterThan(w1);
    expect(w3).toBeLessThan(3 * w1);
    expect(w3).toBeLessThan(1.2 + 1); // never above k1 + 1
  });

  it("weights a term less in a longer chunk", () => {
    const short = bm25DocumentVector("valve brass");
    const long = bm25DocumentVector(`valve ${"filler ".repeat(500)}`);
    const weight = (v: ReturnType<typeof bm25DocumentVector>) =>
      v.values[v.indices.indexOf(termId("valve"))]!;
    expect(weight(long)).toBeLessThan(weight(short));
  });

  it("makes rare terms count more than common ones", () => {
    expect(bm25Idf(1, 100)).toBeGreaterThan(bm25Idf(50, 100));
    expect(bm25Idf(100, 100)).toBeGreaterThan(0);
  });

  it("hashes terms to stable non-negative 31-bit ids", () => {
    expect(termId("vlv-103")).toBe(termId("vlv-103"));
    expect(termId("vlv-103")).not.toBe(termId("vlv-123"));
    expect(termId("x")).toBeGreaterThanOrEqual(0);
    expect(termId("x")).toBeLessThan(2 ** 31);
  });
});

describe("reciprocalRankFusion", () => {
  const ids = (...list: string[]) => list.map((id) => ({ id }));

  it("puts items that both lists rank first, then items only one list found", () => {
    const fused = reciprocalRankFusion([ids("a", "b", "c"), ids("c", "b", "d")]);
    // c (ranks 3 and 1) edges out b (2 and 2); a and d were found once.
    expect(fused.map((f) => f.item.id)).toEqual(["c", "b", "a", "d"]);
    expect(fused[1]!.score).toBeCloseTo(2 / 62);
    expect(fused[0]!.score).toBeCloseTo(1 / 63 + 1 / 61);
  });

  it("keeps an item found by only one list", () => {
    const fused = reciprocalRankFusion([ids("a"), ids("z")]);
    expect(fused.map((f) => f.item.id).sort()).toEqual(["a", "z"]);
  });

  it("handles empty lists", () => {
    expect(reciprocalRankFusion([[], []])).toEqual([]);
  });
});
