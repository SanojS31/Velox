# Velox

[![CI](https://github.com/SanojS31/Velox/actions/workflows/ci.yml/badge.svg)](https://github.com/SanojS31/Velox/actions/workflows/ci.yml)
[![CD](https://github.com/SanojS31/Velox/actions/workflows/cd.yml/badge.svg)](https://github.com/SanojS31/Velox/actions/workflows/cd.yml)

Ask questions about your documents and get answers backed by verified, clickable quotes.

**Live demo:** [velox-sanoj.vercel.app](https://velox-sanoj.vercel.app) · demo login `demo@velox.app` / `Velox@12345`

> The demo account is shared, so please don't upload anything private. The backend runs on a free tier: if it has been idle, the first request can take up to a minute.

<img src="docs/screenshots/chat-split-view.png" alt="A PDF next to the chat, with the cited passage highlighted on the page" width="100%">

<img src="docs/demo.gif" alt="Opening a PDF from the library, asking a question, and clicking citations to highlight the matching table rows" width="100%">

## What makes it different

- **Hybrid search, measured.** Vector search and BM25 keyword search are merged with reciprocal rank fusion, so exact codes such as `VLV-103` are found as reliably as paraphrased questions. An [evaluation set](#evaluation) of 78 questions showed the gain before it shipped.
- **Citations are checked, not trusted.** The model must quote its source word for word, and the server looks for each quote in that source while the answer streams. Quotes that aren't there are removed. If none verify, the answer becomes "I couldn't find a reliable answer to that in this document."
- **One click to the evidence.** The document sits next to the chat. Clicking a citation scrolls to the passage and highlights it, on PDF pages and on DOCX/TXT text.
- **Saved conversations with follow-up questions.** Each document keeps its chats, grouped by day. A follow-up such as "and its price?" is rewritten into a full question before searching.
- **A library of documents, not a list of files.** Tiles show the real first page, rendered in the browser with pdf.js.
- **Documents can't give orders.** The prompt marks sources as untrusted data, and an answer without a single verified quote is replaced.
- **Hand-rolled RAG.** Chunking, retrieval, prompting and citation parsing are small tested modules, with no LangChain.

| Library with real page thumbnails                                  | Sign-in with interactive crystal                                |
| ------------------------------------------------------------------ | --------------------------------------------------------------- |
| ![Library with real page thumbnails](docs/screenshots/library.png) | ![Sign-in with interactive crystal](docs/screenshots/login.png) |

## Engineering challenges

- **Verifying quotes mid-stream.** A `[[n|"quote"]]` marker can be split across any number of stream chunks, and models also group several in one pair of brackets, drop a bracket or use curly quotes. [The parser](packages/ai-rag/src/citations.ts) holds back only an unfinished marker, accepts the malformed forms, checks each quote against its source, and removes marker syntax that still makes no sense.
- **Citing the right page.** A chunk can run over a page break, so the page it starts on is not always the page the quote is on. [The chunker](packages/ai-rag/src/chunker.ts) records which characters of a chunk came from which page, and [the verifier](packages/ai-rag/src/citations.ts) maps the quote's offset in the chunk to a page.
- **Highlighting across pdf.js text spans.** pdf.js splits a page into many small spans, so one quote can cross several spans, lines or table cells, with different spacing and hyphenation from the stored text. [The matcher](apps/web/src/lib/viewer/quote-match.ts) compares the joined text without spaces, hyphens and table markup, then maps the match back to an exact range in each span.
- **Rebuilding text from overlapping chunks.** DOCX and TXT files are shown as text put back together from their chunks, which can repeat the end of the previous chunk and a table's column names. [The page builder](apps/api/src/modules/documents/pages.ts) finds the longest overlap that starts and ends on a word boundary and removes it, along with any column names repeated before it.

## Evaluation

[`packages/eval`](packages/eval) measures retrieval and answers on 78 questions about four made-up documents: a 360-product catalogue where the same code numbers repeat across categories, an employee handbook, a templated API reference and a warehouse manual. The questions cover exact codes, plain facts, paraphrases, multi-part questions and questions the documents cannot answer. It runs the real parser, chunker, Gemini embeddings, retriever and generator; only Qdrant is replaced by an exact in-memory search.

| Retrieval | hit@1 | hit@5 | All evidence in top 5 | MRR  |
| --------- | ----- | ----- | --------------------- | ---- |
| Dense     | 82%   | 99%   | 96%                   | 0.90 |
| Hybrid    | 85%   | 100%  | 99%                   | 0.92 |

With dense retrieval, answers were correct for 96% of answerable questions across three runs, every unanswerable question was declined, and 99% of 279 citations pointed at the right passage. The three questions that failed every time each asked about two codes or terms, and one of them ranked outside the top five; hybrid search brings all three into it. The evaluation also caught a bug: the model sometimes wrote a line break inside a quote as the characters `\n`, so a correct answer failed verification and was hidden. Quotes are now unescaped before they are checked.

```bash
pnpm eval                     # retrieval, using cached embeddings
pnpm eval --hybrid --answers  # hybrid retrieval, plus answers from the chat model
```

## Architecture

```mermaid
flowchart TB
  web["Web app<br/>Next.js"]

  subgraph process["API process"]
    api["REST and SSE API<br/>Express"]
    worker["Worker<br/>ingestion, cleanup, janitor"]
  end

  mongo[("MongoDB<br/>users, documents, chunks")]
  redis[("Redis<br/>BullMQ queues, rate limits")]
  qdrant[("Qdrant<br/>dense and BM25 vectors")]
  s3[("S3 storage<br/>original files")]
  gemini["Gemini API"]

  web -->|"/api/v1"| api
  api --> mongo
  api -->|"add jobs"| redis
  api --> s3
  api -->|"hybrid search"| qdrant
  api -->|"embed, answer"| gemini
  redis -->|"run jobs"| worker
  worker --> mongo
  worker --> s3
  worker --> qdrant
  worker -->|"embed chunks"| gemini
```

The worker is its own package, but it runs inside the API process ([why](docs/adr/0005-modular-monolith-with-worker.md)).

What happens for one question:

```mermaid
sequenceDiagram
  participant W as Web
  participant A as API
  participant G as Gemini
  participant Q as Qdrant
  participant M as MongoDB

  W->>A: POST /api/v1/chat
  A->>M: check the document belongs to the user and is indexed
  A->>M: load the last messages of the conversation
  opt a follow-up question
    A->>G: rewrite it to stand on its own
  end
  A->>G: embed the question
  G-->>A: 768-dimension vector
  par
    A->>Q: top 20 by vector, for this user, document and version
  and
    A->>Q: top 20 by BM25 keywords, same filter
  end
  A->>A: merge the two rankings (reciprocal rank fusion), keep 5
  A->>M: load the chunk text
  A->>G: rules, earlier messages, numbered sources and the question
  loop while the answer streams
    G-->>A: text with [[n|"quote"]] markers
    A->>A: look for each quote in source n
    A-->>W: chunk (answer text)
    A-->>W: citation (verified quote, page, section)
  end
  opt no quote could be verified
    A-->>W: replace (swap the answer for the fallback)
  end
  A-->>W: done (citations grouped by page)
  A->>M: save the question and the answer with its citations
```

The event types are documented in [`packages/shared/src/chat.ts`](packages/shared/src/chat.ts).

## Ingestion pipeline

1. **Upload.** The API checks the file, stores the original in S3 and adds a job to the queue. The same file uploaded twice is stored once.
2. **Parse.** PDF (text, headings and tables), DOCX (including tables) and TXT become structured blocks with page numbers where the format has them.
3. **Chunk.** About 800 tokens each with 120 of overlap. Chunks follow headings and keep the header row with a split table.
4. **Embed.** `gemini-embedding-001` at 768 dimensions, with the section title included. Rate limits are retried with backoff.
5. **Index.** Each chunk goes to Qdrant under a new version number, with its embedding and its BM25 term weights (Qdrant applies the IDF). The version becomes searchable only once every chunk is confirmed stored.

The library shows the current stage (parsing, chunking, embedding, indexing) with a percentage. Failed jobs retry up to 5 times, and stuck documents are queued again automatically.

## Tech stack

| Area     | Used                                                                                                                        |
| -------- | --------------------------------------------------------------------------------------------------------------------------- |
| Web      | Next.js 15, React 19, Tailwind CSS 4, TanStack Query 5, Motion, pdf.js, react-markdown, KaTeX, React Three Fiber (three.js) |
| API      | Express 5, Zod 4, Helmet, jose, Argon2 (`@node-rs/argon2`), rate-limiter-flexible, busboy, Pino                             |
| Jobs     | BullMQ 6 on Redis 7                                                                                                         |
| Data     | MongoDB 8 with Mongoose 9, Qdrant, S3-compatible storage ([VersityGW locally](docs/adr/0006-s3-compatible-storage.md))      |
| AI       | Gemini through `@google/genai`: `gemini-embedding-001` and `gemini-3.5-flash-lite`                                          |
| Parsing  | unpdf, fflate, fast-xml-parser                                                                                              |
| Tooling  | TypeScript, pnpm workspaces, Vitest 5, Supertest, ESLint, Prettier                                                          |
| Delivery | Docker, GitHub Actions (CI and CD), GitHub Container Registry, Render, Vercel                                               |

## Security

- **Passwords:** Argon2id (19 MiB, 2 iterations). Unknown emails take as long to reject as wrong passwords.
- **Sessions:** 15-minute access token and 7-day refresh token in HttpOnly cookies. Refresh tokens rotate, are stored hashed, and replaying an old one revokes the whole login.
- **Cross-site requests:** SameSite=Lax cookies and an Origin allow-list on every write, plus a CSRF header check on refresh, logout, chat, upload, retry and delete.
- **Rate limits:** 30 auth requests per IP and 8 login attempts per IP and email every 15 minutes, 20 uploads per user an hour, and 15 questions per user a minute. They fall back to memory if Redis is down.
- **Uploads:** file type checked from the bytes, 10 MB limit, 20 documents per user. DOCX files are checked for zip bombs twice: declared sizes on upload, and real decompressed bytes while parsing.
- **Isolation:** document queries are filtered by user, and the vector store requires a user ID for every search and delete.
- **Model output:** rendered as React elements, never as raw HTML. Links and images in an answer are not rendered.
- **Prompt injection:** sources are labelled as untrusted data, and an answer without a single verified quote is replaced. This lowers the risk but can't rule it out.

## Deployment

Every push to `main` goes through [CI](.github/workflows/ci.yml). Only when it passes does [CD](.github/workflows/cd.yml) run: it builds the [API](apps/api/Dockerfile) and [web](apps/web/Dockerfile) Docker images and pushes them to GitHub Container Registry, deploys the API on Render through a deploy hook, waits until `/api/v1/health` reports the new commit, then smoke-tests the API, the web app and the web-to-API route. Vercel deploys the web app from the same push.

The live demo runs entirely on free tiers:

| Part                                           | Where                                                |
| ---------------------------------------------- | ---------------------------------------------------- |
| Web app (Next.js)                              | Vercel, forwarding `/api/v1` to the API              |
| API and ingestion worker (one Node.js process) | Render web service                                   |
| Queue (BullMQ)                                 | Render Key Value                                     |
| Database                                       | MongoDB Atlas                                        |
| Vectors                                        | Qdrant Cloud                                         |
| Original files                                 | Amazon S3, through an IAM user limited to one bucket |

## Getting started

You need Node.js 22.12 or newer, pnpm (`corepack enable`), Docker, and a [Gemini API key](https://aistudio.google.com/apikey).

```bash
git clone https://github.com/SanojS31/Velox.git
cd Velox
pnpm install
cp .env.example .env
```

Set `JWT_ACCESS_SECRET` and `GEMINI_API_KEY` in `.env`. [`.env.example`](.env.example) explains every variable. Then start MongoDB, Redis, Qdrant and storage, and the API:

```bash
pnpm infra:up
pnpm dev:api
```

The worker starts with the API, so there is nothing else to run for ingestion. In a second terminal:

```bash
pnpm dev:web
```

Open <http://localhost:3000> and create an account.

To run the API and web app as the production containers instead, stop the dev servers and run:

```bash
docker compose --profile app up --build
```

## Testing

```bash
pnpm test:unit   # 409 tests, no services needed
pnpm test:int    # 143 tests, needs pnpm infra:up and .env
pnpm typecheck
pnpm lint
```

- **Unit:** PDF, DOCX and TXT parsing, chunking, embedding retries, BM25 terms and rank fusion, retrieval, quote verification with the stream cut at every position, follow-up rewriting, tokens, upload checks, the evaluation's scoring and dataset, and how the web app renders formulas and numbers and highlights citations. All PDFs are generated by the tests.
- **Integration:** auth, profile, documents, chat and saved conversations over HTTP, the ingestion worker and the hybrid index backfill, against real MongoDB, Redis, Qdrant and S3 storage. Only Gemini is faked.

[CI](.github/workflows/ci.yml) runs on pushes and pull requests to `main`: lint and typecheck first, then unit and integration tests in parallel. A passing push to `main` starts [CD](#deployment).

## Project structure

```text
apps/
  api/         Express API: auth, profile, documents, chat, conversations. Also starts the worker
  web/         Next.js front end
  worker/      Ingestion, cleanup and janitor jobs
packages/
  ai-rag/      Chunker, embeddings, BM25 and rank fusion, retriever, prompt, citation verification, generator
  core/        Mongoose models and the Redis, BullMQ, S3 and Qdrant clients
  eval/        Evaluation set: corpus, questions, scoring and the pnpm eval runner
  parsers/     PDF, DOCX and TXT parsing, and file validation
  shared/      Types, schemas and constants shared by the API, worker and packages
docs/adr/      Architecture decision records
```

## Design decisions

- [Hand-rolled RAG](docs/adr/0001-hand-rolled-rag-no-langchain.md): the pipeline is short, and its hard parts are the ones a framework hides.
- [Verified quote citations](docs/adr/0002-verified-quote-citations.md): the server proves each quote exists, and accepts swapping an answer at the end to keep streaming.
- [Dense retrieval first, hybrid after evaluation](docs/adr/0003-dense-retrieval-first.md): BM25 and rank fusion were added once the evaluation set showed where dense search failed.
- [Cookie auth with rotating refresh tokens](docs/adr/0004-cookie-auth-rotating-refresh.md): tokens stay out of reach of scripts, and theft is detectable.
- [Modular monolith with an embedded worker](docs/adr/0005-modular-monolith-with-worker.md): one process to run, with a queue between the API and ingestion.

## Limitations and roadmap

- Scanned PDFs are rejected with a clear message. OCR is planned.
- A chat covers one document at a time.
- Files are the only source. Adding a document by URL is planned.
- A sentence can still appear without a citation when its quote fails verification. The quote is removed, but the sentence stays.
- The section name on a citation comes from where its chunk starts, not from where the quote is, so it can name an earlier section.
- The evaluation checks answers for required facts rather than having a model judge them, so a correct answer worded unexpectedly can be marked wrong.
- Gemini's free tier has per-minute and per-day limits. Indexing retries and slows down, while a chat answer fails with an error once the day's limit is used up.

## License

[MIT](LICENSE)

## Author

Sanoj S · [LinkedIn](https://linkedin.com/in/sanoj-s/) · [GitHub](https://github.com/SanojS31)
