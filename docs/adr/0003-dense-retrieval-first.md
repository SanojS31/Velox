# ADR 0003: Dense retrieval first

Status: accepted

## Context

Hybrid search (BM25 plus vectors, merged with reciprocal rank fusion) often beats dense search on
names, codes and exact numbers. It also adds a second index and more to tune, and without a baseline
there is no way to show that it helped here.

## Decision

Start with dense vectors only: `gemini-embedding-001` at 768 dimensions, cosine distance, top 5 chunks,
filtered by user, document and index version. Each chunk is embedded together with its section path.
Add BM25 and RRF only after an evaluation set gives a baseline to compare against.

## Consequences

- One index to keep consistent, and one embedding call per question.
- Questions about rare identifiers may miss the right chunk. The answer is then "couldn't find", not
  an invented one (ADR 0002).
- The evaluation does not exist yet. It comes before any tuning.
- The collection name contains the model and dimensions, so changing either starts a clean index.

## Follow-up: hybrid retrieval (December 2026)

The evaluation set (`packages/eval`, 78 questions over four documents) now exists. With dense
retrieval only, three multi-part questions failed in every run: each asked about two product codes
or terms, and one of them ranked sixth or lower, outside the five chunks the model sees.

BM25 was added as sparse vectors in Qdrant (the `idf` modifier supplies the IDF part), with codes
such as `VLV-103` kept as single terms, and merged with the dense ranking by reciprocal rank fusion
(k = 60, 20 candidates from each search). On the same questions and embeddings:

| Retrieval | hit@1 | hit@5 | all evidence in top 5 | MRR  |
| --------- | ----- | ----- | --------------------- | ---- |
| Dense     | 82%   | 99%   | 96%                   | 0.90 |
| Hybrid    | 85%   | 100%  | 99%                   | 0.92 |

Hybrid is now the default. It uses a new collection (name ending in `_hybrid`); documents indexed
before it are copied into it from their stored chunks at start-up, and are answered from the old
dense-only collection until then.
