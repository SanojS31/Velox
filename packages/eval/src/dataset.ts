import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

export const PACKAGE_DIR = path.resolve(import.meta.dirname, "..");
export const CORPUS_DIR = path.join(PACKAGE_DIR, "corpus");
export const QUESTIONS_FILE = path.join(PACKAGE_DIR, "questions.json");

/** The documents the questions are asked about, by id. */
export const DOCUMENTS = {
  catalogue: "catalogue.md",
  handbook: "handbook.md",
  api: "api-reference.md",
  manual: "warehouse-manual.md",
} as const;

export type DocumentId = keyof typeof DOCUMENTS;

export const QUESTION_TYPES = [
  "exact-code",
  "fact",
  "paraphrase",
  "multi-part",
  "unanswerable",
] as const;

export type QuestionType = (typeof QUESTION_TYPES)[number];

/** One required piece of an answer: a term, or a list of terms of which any one will do. */
const requirementSchema = z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]);

const questionSchema = z
  .object({
    id: z.string().regex(/^[a-z]+-\d{2}$/),
    doc: z.enum(Object.keys(DOCUMENTS) as [DocumentId, ...DocumentId[]]),
    type: z.enum(QUESTION_TYPES),
    question: z.string().min(5),
    /** Passages that a retrieved chunk must contain to count as relevant. All are needed. */
    evidence: z.array(z.string().min(3)),
    /** What a correct answer must say. */
    mustInclude: z.array(requirementSchema),
  })
  .refine((q) => (q.type === "unanswerable") === (q.evidence.length === 0), {
    message: "unanswerable questions have no evidence, and every other question has some",
  })
  .refine((q) => (q.type === "unanswerable") === (q.mustInclude.length === 0), {
    message: "unanswerable questions have no mustInclude, and every other question has some",
  });

const questionsFileSchema = z.object({
  version: z.literal(1),
  questions: z.array(questionSchema).min(1),
});

export type Requirement = z.infer<typeof requirementSchema>;
export type EvalQuestion = z.infer<typeof questionSchema>;

export interface CorpusDocument {
  id: DocumentId;
  file: string;
  text: string;
}

export function loadQuestions(file = QUESTIONS_FILE): EvalQuestion[] {
  const parsed = questionsFileSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  const seen = new Set<string>();
  for (const q of parsed.questions) {
    if (seen.has(q.id)) throw new Error(`Duplicate question id ${q.id}`);
    seen.add(q.id);
  }
  return parsed.questions;
}

export function loadCorpus(dir = CORPUS_DIR): CorpusDocument[] {
  return (Object.entries(DOCUMENTS) as [DocumentId, string][]).map(([id, file]) => ({
    id,
    file,
    // Git on Windows may check the files out with CRLF; results must not depend on that.
    text: readFileSync(path.join(dir, file), "utf8").replace(/\r\n/g, "\n"),
  }));
}

/** A short fingerprint, saved with results, so runs on different data are not compared. */
export function fingerprint(...parts: string[]): string {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part).update("\0");
  return hash.digest("hex").slice(0, 12);
}
