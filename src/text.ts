// Text helpers every module shares, so that "the same message" means one thing.

/** `\r\n` to `\n`, every whitespace run to one space, ends trimmed (SPEC 6.2). */
export function normalise(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** `1 message`, `2 messages`. */
export function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? "" : "s"}`;
}

/**
 * One whole number as a bank prints it, in the digits of any script: `7724`, `1,234.50`,
 * `.1`, `-828.17`.
 */
export const NUMBER = /-?(?:\.(?=\p{Nd}))?\p{Nd}+(?:[.,\u066b\u066c]\p{Nd}+)*/gu;

/** Words that open a message and name its group, in `mask` and in `unmatched`. */
const OPENING_WORDS = 5;

/** The first words of a message, normalised. */
export function firstWords(text: string): string {
  return normalise(text).split(" ").slice(0, OPENING_WORDS).join(" ");
}

/** The first words with numbers removed and in lowercase, so that amounts split no group. */
export function openingKey(text: string): string {
  return firstWords(text.replace(NUMBER, "")).toLowerCase();
}

/** Lowercase with whitespace removed, so `cb sms` and `Cb SMS` are one sender (SPEC 6.1). */
export function senderKey(sender: string): string {
  return sender.toLowerCase().replace(/\s+/g, "");
}

/**
 * Identifies a message's wording without keeping it: the first 16 hex characters of the
 * SHA-256 of the normalised text with every digit, of any script, replaced by `#` (SPEC 8.1).
 */
export function shapeHash(text: string): string {
  const shape = normalise(text).replace(/\p{Nd}/gu, "#");
  return new Bun.CryptoHasher("sha256").update(shape).digest("hex").slice(0, 16);
}

/** Hex SHA-256 of a string. */
export function sha256(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}
