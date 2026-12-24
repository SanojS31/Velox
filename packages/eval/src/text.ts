/**
 * Text matching for scoring. Both sides go through the same normalisation, so "Rs 4,060",
 * "₹4060" and "rs 4060" all match, and "8%" matches "8 percent".
 */
export function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/₹\s*/g, "rs ")
    .replace(/%/g, " percent")
    .replace(/(\d),(?=\d)/g, "$1")
    .replace(/\*\*|__/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Whether a chunk holds an evidence passage, ignoring case, spacing and number formatting. */
export function containsEvidence(chunkText: string, evidence: string): boolean {
  return normalize(chunkText).includes(normalize(evidence));
}

const ALNUM = /[\p{L}\p{N}]/u;
const DIGIT = /\p{N}/u;

/**
 * Whether an answer contains a term. The term must start at a word boundary, so "9 days" is not
 * found in "19 days". When it ends in a digit it must also end at one, so "50" is not found in
 * "500". A term that ends in letters may be a stem: "declin" matches "declined".
 */
export function includesTerm(answer: string, term: string): boolean {
  const text = normalize(answer);
  const needle = normalize(term);
  if (!needle) return false;
  let from = 0;
  for (;;) {
    const at = text.indexOf(needle, from);
    if (at === -1) return false;
    const before = text[at - 1];
    const after = text[at + needle.length];
    const startsClean = before === undefined || !ALNUM.test(before);
    const endsClean =
      !DIGIT.test(needle.at(-1) as string) || after === undefined || !DIGIT.test(after);
    if (startsClean && endsClean) return true;
    from = at + 1;
  }
}

/** Removes the [n] citation markers that the app puts in answers. */
export function stripCitationMarkers(answer: string): string {
  return answer.replace(/\[\d+\]/g, "");
}
