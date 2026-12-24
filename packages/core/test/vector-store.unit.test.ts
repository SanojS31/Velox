import { describe, expect, it } from "vitest";
import { legacyCollectionName, pointIdFor, vectorCollectionName } from "../src/vector-store.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("pointIdFor", () => {
  it("returns a valid UUID that Qdrant accepts", () => {
    expect(pointIdFor("6b2390faccedafea1b3b2da1", 1, 0)).toMatch(UUID);
  });

  it("is stable, so writing a chunk twice overwrites one point", () => {
    expect(pointIdFor("doc", 2, 7)).toBe(pointIdFor("doc", 2, 7));
  });

  it("differs for another document, version or chunk", () => {
    const ids = new Set([
      pointIdFor("doc", 1, 0),
      pointIdFor("doc", 1, 1),
      pointIdFor("doc", 2, 0),
      pointIdFor("other", 1, 0),
    ]);
    expect(ids.size).toBe(4);
  });

  it("does not confuse version 1 chunk 12 with version 11 chunk 2", () => {
    expect(pointIdFor("doc", 1, 12)).not.toBe(pointIdFor("doc", 11, 2));
  });
});

describe("vectorCollectionName", () => {
  it("includes the model, size and hybrid layout", () => {
    expect(vectorCollectionName("docmind", "gemini-embedding-001", 768)).toBe(
      "docmind_gemini-embedding-001_768_hybrid",
    );
  });

  it("keeps the old name for the dense-only collection", () => {
    expect(legacyCollectionName("docmind", "gemini-embedding-001", 768)).toBe(
      "docmind_gemini-embedding-001_768",
    );
  });

  it("replaces characters Qdrant does not allow", () => {
    expect(vectorCollectionName("my app", "models/x.y", 64)).toBe("my_app_models_x_y_64_hybrid");
  });
});
