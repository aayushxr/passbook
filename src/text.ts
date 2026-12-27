// Text helpers every module shares, so that "the same message" means one thing.

/** `\r\n` to `\n`, every whitespace run to one space, ends trimmed (SPEC 6.2). */
export function normalise(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Lowercase with whitespace removed, so `cb sms` and `Cb SMS` are one sender (SPEC 6.1). */
export function senderKey(sender: string): string {
  return sender.toLowerCase().replace(/\s+/g, "");
}

/**
 * Identifies a message's wording without keeping it: the first 16 hex characters of the
 * SHA-256 of the normalised text with every digit replaced by `#` (SPEC 8.1).
 */
export function shapeHash(text: string): string {
  const shape = normalise(text).replace(/\d/g, "#");
  return new Bun.CryptoHasher("sha256").update(shape).digest("hex").slice(0, 16);
}

/** Hex SHA-256 of a string. */
export function sha256(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}
