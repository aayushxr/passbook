// Reads the plain text out of `message.attributedBody` (SPEC section 7).
//
// The column holds an NSAttributedString archived by NSArchiver in the typedstream format.
// The string's bytes sit right after the `NSString` class record:
//
//   04 0b "streamtyped" ...          header, little-endian
//   ... 84 08 "NSString" 01 94       class name, version, superclass reference
//   84 01 "+"                        type encoding: one byte array
//   <length> <UTF-8 bytes>           the text
//   86 ...                           attribute runs, which the reader does not need
//
// This reads that one string and does not interpret the rest of the archive.

const SIGNATURE = bytes("\x04\x0bstreamtyped");
const CLASS_NAME = bytes("NSString");
/** A new type encoding, one character long, `+`. */
const BYTE_ARRAY = Uint8Array.of(0x84, 0x01, 0x2b);
/** The version and superclass reference between the class name and the type encoding. */
const CLASS_TAIL_MAX = 8;

const INT16 = 0x81;
const INT32 = 0x82;

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** The text of an archived NSAttributedString, or null when the blob does not hold one. */
export function decodeAttributedBody(blob: Uint8Array): string | null {
  if (indexOf(blob, SIGNATURE, 0, SIGNATURE.length) !== 0) return null;

  const name = indexOf(blob, CLASS_NAME, SIGNATURE.length, blob.length);
  if (name < 0) return null;
  const afterName = name + CLASS_NAME.length;
  const marker = indexOf(blob, BYTE_ARRAY, afterName, afterName + CLASS_TAIL_MAX);
  if (marker < 0) return null;

  const length = readLength(blob, marker + BYTE_ARRAY.length);
  if (!length || length.end + length.value > blob.length) return null;
  try {
    return utf8.decode(blob.subarray(length.end, length.end + length.value));
  } catch {
    return null;
  }
}

/**
 * A typedstream integer: one byte up to 127, else a tag followed by 16 or 32 little-endian
 * bits. Anything else at this position is not a length.
 */
function readLength(blob: Uint8Array, at: number): { value: number; end: number } | null {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const first = blob[at];
  if (first === undefined) return null;
  if (first < 0x80) return { value: first, end: at + 1 };
  let value: number;
  let end: number;
  if (first === INT16 && at + 3 <= blob.length) {
    value = view.getInt16(at + 1, true);
    end = at + 3;
  } else if (first === INT32 && at + 5 <= blob.length) {
    value = view.getInt32(at + 1, true);
    end = at + 5;
  } else {
    return null;
  }
  return value < 0 ? null : { value, end };
}

/** First position in `[from, to)` where `needle` starts, or -1. */
function indexOf(haystack: Uint8Array, needle: Uint8Array, from: number, to: number): number {
  const last = Math.min(to, haystack.length) - needle.length;
  for (let start = from; start <= last; start++) {
    let matched = 0;
    while (matched < needle.length && haystack[start + matched] === needle[matched]) matched++;
    if (matched === needle.length) return start;
  }
  return -1;
}

function bytes(ascii: string): Uint8Array {
  return Uint8Array.from(ascii, (char) => char.charCodeAt(0));
}
