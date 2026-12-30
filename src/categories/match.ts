// Compares the names banks print for one shop (SPEC 21.3).

/** Companies that take a payment for a shop and print their own name before its name. */
const PROCESSORS = /^(?:cybs|mft|noq|paypal|pfa|skp|sp|sq|tap)\s*\*+\s*|^cybs /;

/** Banks cut a long name off, each at its own length, so only a long one can be the start. */
const MAY_BE_CUT = 16;

/** Small letters, a space for every other sign, and no number at the end. */
export function foldName(name: string): string {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(PROCESSORS, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()
    .replace(/(?<=\S)(?: \p{N}+)+$/u, "");
}

/**
 * Whether a folded name is the shop `match` stands for: the same, or that and more words. A
 * long name can also have been cut in the middle of a word, on either side.
 */
export function isShop(match: string, folded: string): boolean {
  return (
    folded === match ||
    folded.startsWith(`${match} `) ||
    (match.length >= MAY_BE_CUT && folded.startsWith(match)) ||
    (folded.length >= MAY_BE_CUT && match.startsWith(folded))
  );
}

/** Shorter ones begin too many other words to be told from a word that was cut off. */
const CUT_WORD = 5;

/** Whether a folded name has the word, or ends in the start of it where the bank cut it off. */
export function hasWord(word: string, folded: string): boolean {
  if (` ${folded} `.includes(` ${word} `)) return true;
  const last = folded.slice(folded.lastIndexOf(" ") + 1);
  return folded.length >= MAY_BE_CUT && last.length >= CUT_WORD && word.startsWith(last);
}

/** The entry that fits a folded name: the same name first, and then the longest. */
export function findShop<T extends { match: string }>(
  entries: readonly T[],
  folded: string,
): T | undefined {
  let best: T | undefined;
  for (const entry of entries) {
    if (entry.match === folded) return entry;
    if (entry.match.length > (best?.match.length ?? 0) && isShop(entry.match, folded)) best = entry;
  }
  return best;
}
