# @docmind/eval

Measures how well Velox finds the right passage and answers from it, so that changes such as
hybrid search can be judged against numbers instead of impressions.

## What it runs

- **Corpus:** four made-up documents in `corpus/`:
  - a product catalogue of 360 products with codes such as `VLV-122`, where the same number recurs
    across categories and many names differ only by a series (75 chunks);
  - an employee handbook;
  - a REST API reference whose endpoint sections all follow one template;
  - a warehouse operations manual (13 chunks, two sections each).

  The catalogue and API reference are generated from seeded data
  (`pnpm --filter @docmind/eval corpus`); the handbook and manual are written by hand.

- **Questions:** 78 in `questions.json`, of five types: exact codes, plain facts, paraphrased
  questions, multi-part questions, and questions the documents cannot answer. Each answerable
  question lists the evidence passages a retrieved chunk must contain and the facts a correct answer
  must state.
- **Pipeline:** the real parser, chunker, Gemini embedder, retriever and answer generator. Only
  Qdrant and MongoDB are replaced, by an exact in-memory search, so no services need to run.

## Usage

```bash
pnpm eval                    # retrieval only: embeddings, no chat model
pnpm eval --answers          # also generate and score answers (about 5 seconds a question)
pnpm eval --answers --repeat 3  # ask each question 3 times to separate flaky answers from real failures
pnpm eval --doc manual       # one document only
pnpm eval --update-baseline  # save this run as baseline.json
pnpm eval --help
```

It reads `GEMINI_API_KEY` and the model settings from the `.env` file at the repository root.
Embeddings are cached in `.cache/`, so later runs make almost no embedding calls. Each run writes
`results/latest.json` and shows its change against `baseline.json`.

## Metrics

| Metric             | Meaning                                                                         |
| ------------------ | ------------------------------------------------------------------------------- |
| hit@k              | Share of questions with a chunk holding the evidence in the top k               |
| all@5              | Share with every evidence passage in the top 5, which multi-part questions need |
| MRR                | Mean of 1 / rank of the first relevant chunk                                    |
| correct answers    | Answerable questions whose answer states every required fact                    |
| wrongly refused    | Answerable questions where the app said it could not find an answer             |
| correctly refused  | Unanswerable questions where the app declined to answer                         |
| citation precision | Citations that point to a chunk holding the evidence                            |

The chat sends the top 5 chunks to the model, so a question whose evidence is not in the top 5 can
not be answered.

The unit tests check the dataset itself: every evidence passage is in a chunk, the chunks holding it
contain the expected answer, and the generated corpus matches the committed files. They make no API
calls.

## Limits

- Answers are checked by required terms, not judged by a model, so a correct answer worded in an
  unexpected way can be marked wrong. The list of wrong answers is there to read.
- The corpus is plain text. PDF extraction is tested separately and is not measured here.
- The handbook and API reference have about ten chunks each, so hit@5 is easy on them; hit@1 and MRR
  say more. The catalogue is the hard case for retrieval.
- The model does not always give the same answer. With `--repeat`, a question that is right in some
  runs and wrong in others is listed as flaky, apart from questions that fail every time.
