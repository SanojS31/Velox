import { ApiError, GoogleGenAI } from "@google/genai";

/** Turns text into vectors. The rest of the system only sees this interface, so the provider can change. */
export interface EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  /** Embeds chunks for storage. Results are in the same order as the input. */
  embedDocuments(texts: string[]): Promise<number[][]>;
  /** Embeds a user question for searching. */
  embedQuery(text: string): Promise<number[]>;
}

/** A chunk is embedded together with its section path, which helps short chunks find their topic. */
export function chunkEmbeddingText(chunk: { sectionTitle?: string | null; text: string }): string {
  return chunk.sectionTitle ? `${chunk.sectionTitle}\n\n${chunk.text}` : chunk.text;
}

/** `permanent` errors (bad key, unknown model, invalid input) will not go away on retry. */
export class EmbeddingError extends Error {
  readonly permanent: boolean;

  constructor(message: string, permanent: boolean, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "EmbeddingError";
    this.permanent = permanent;
  }
}

/**
 * Gemini only returns unit-length vectors at its full size. When the vector is cut down to fewer
 * dimensions it must be normalised again, otherwise cosine scores are not comparable.
 */
export function l2Normalize(vector: number[]): number[] {
  let sum = 0;
  for (const v of vector) sum += v * v;
  const norm = Math.sqrt(sum);
  return norm === 0 ? vector : vector.map((v) => v / norm);
}

/** The small part of the Google SDK that we use, so tests can replace it. */
export interface GeminiLike {
  models: {
    embedContent(params: {
      model: string;
      contents: string[];
      config: { taskType: string; outputDimensionality: number };
    }): Promise<{ embeddings?: { values?: number[] }[] }>;
  };
}

export interface GeminiEmbedderOptions {
  /** Required unless a client is passed in. */
  apiKey?: string;
  client?: GeminiLike;
  model?: string;
  dimensions?: number;
  /** Texts per request. Gemini accepts up to 100. */
  batchSize?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

function statusOf(err: unknown): number | undefined {
  if (err instanceof ApiError) return err.status;
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
}

/** Rate limits, timeouts, server errors and network failures are worth retrying. Anything else is not. */
function isTransient(err: unknown): boolean {
  const status = statusOf(err);
  if (status === undefined) return true;
  return status === 408 || status === 429 || status >= 500;
}

export function createGeminiEmbedder(options: GeminiEmbedderOptions): EmbeddingProvider {
  const model = options.model ?? "gemini-embedding-001";
  const dimensions = options.dimensions ?? 768;
  const batchSize = Math.min(100, Math.max(1, options.batchSize ?? 16));
  const maxRetries = options.maxRetries ?? 6;
  const baseDelay = options.baseDelayMs ?? 1000;
  const maxDelay = options.maxDelayMs ?? 30_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = options.random ?? Math.random;

  let client = options.client;
  if (!client) {
    if (!options.apiKey) throw new Error("A Gemini API key is required");
    client = new GoogleGenAI({ apiKey: options.apiKey }) as unknown as GeminiLike;
  }
  const api = client;

  async function embedBatch(texts: string[], taskType: string): Promise<number[][]> {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await api.models.embedContent({
          model,
          contents: texts,
          config: { taskType, outputDimensionality: dimensions },
        });
        const embeddings = response.embeddings ?? [];
        if (embeddings.length !== texts.length) {
          throw new EmbeddingError(
            `Gemini returned ${embeddings.length} embeddings for ${texts.length} texts`,
            true,
          );
        }
        return embeddings.map((e) => {
          const values = e.values ?? [];
          if (values.length !== dimensions) {
            throw new EmbeddingError(
              `Expected ${dimensions} dimensions but Gemini returned ${values.length}`,
              true,
            );
          }
          return dimensions < 3072 ? l2Normalize(values) : values;
        });
      } catch (err) {
        if (err instanceof EmbeddingError) throw err;
        if (!isTransient(err)) {
          const status = statusOf(err);
          throw new EmbeddingError(
            `Gemini rejected the embedding request${status ? ` (HTTP ${status})` : ""}`,
            true,
            { cause: err },
          );
        }
        if (attempt >= maxRetries) {
          throw new EmbeddingError("Gemini embedding failed after several retries", false, {
            cause: err,
          });
        }
        // Exponential backoff with jitter, so parallel workers do not retry in lockstep.
        const delay = Math.min(maxDelay, baseDelay * 2 ** attempt) * (0.5 + random() * 0.5);
        await sleep(delay);
      }
    }
  }

  return {
    model,
    dimensions,
    async embedDocuments(texts) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += batchSize) {
        out.push(...(await embedBatch(texts.slice(i, i + batchSize), "RETRIEVAL_DOCUMENT")));
      }
      return out;
    },
    async embedQuery(text) {
      return (await embedBatch([text], "RETRIEVAL_QUERY"))[0] as number[];
    },
  };
}
