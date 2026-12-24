import { writeFileSync } from "node:fs";
import path from "node:path";
import { buildApiReference } from "../src/corpus/api-reference.js";
import { buildCatalogue } from "../src/corpus/catalogue.js";

/** Writes the generated corpus files. The handbook is written by hand and is not generated. */
const dir = path.resolve(import.meta.dirname, "../corpus");
writeFileSync(path.join(dir, "catalogue.md"), buildCatalogue());
writeFileSync(path.join(dir, "api-reference.md"), buildApiReference());
console.log("Wrote corpus/catalogue.md and corpus/api-reference.md");
