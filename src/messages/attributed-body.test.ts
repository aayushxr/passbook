import { expect, test } from "bun:test";
import { encodeAttributedBody } from "../../test/helpers/messages-db.ts";
import { decodeAttributedBody } from "./attributed-body.ts";

// Archives of made-up strings, written by NSArchiver on macOS. They pin the decoder, and
// the encoder in the test helper, to what the system really produces.
const ARCHIVED = {
  plain: {
    text: "Hello 123",
    base64:
      "BAtzdHJlYW10eXBlZIHoA4QBQISEhBJOU0F0dHJpYnV0ZWRTdHJpbmcAhIQITlNPYmplY3QAhZKEhIQITlNTdHJpbmcBlIQBKwlIZWxsbyAxMjOGhAJpSQEJkoSEhAxOU0RpY3Rpb25hcnkAlIQBaQCGhg==",
  },
  // An NSMutableAttributedString carrying the attribute Messages puts on every body.
  mutableWithAttribute: {
    text: "Hello 123",
    base64:
      "BAtzdHJlYW10eXBlZIHoA4QBQISEhBlOU011dGFibGVBdHRyaWJ1dGVkU3RyaW5nAISEEk5TQXR0cmlidXRlZFN0cmluZwCEhAhOU09iamVjdACFkoSEhA9OU011dGFibGVTdHJpbmcBhIQITlNTdHJpbmcBlYQBKwlIZWxsbyAxMjOGhAJpSQEJkoSEhAxOU0RpY3Rpb25hcnkAlYQBaQGShJiYHV9fa0lNTWVzc2FnZVBhcnRBdHRyaWJ1dGVOYW1lhpKEhIQITlNOdW1iZXIAhIQHTlNWYWx1ZQCVhAEqhIQBcZ8AhoaG",
  },
  arabic: {
    text: "رمز 1234 للخدمات",
    base64:
      "BAtzdHJlYW10eXBlZIHoA4QBQISEhBJOU0F0dHJpYnV0ZWRTdHJpbmcAhIQITlNPYmplY3QAhZKEhIQITlNTdHJpbmcBlIQBKxrYsdmF2LIgMTIzNCDZhNmE2K7Yr9mF2KfYqoaEAmlJARCShISEDE5TRGljdGlvbmFyeQCUhAFpAIaG",
  },
  // Longer than 127 bytes, so the length takes the two-byte form.
  long: {
    text: `Amount: QAR 12.50 Location: SHOP ${"x".repeat(200)}`,
    base64:
      "BAtzdHJlYW10eXBlZIHoA4QBQISEhBJOU0F0dHJpYnV0ZWRTdHJpbmcAhIQITlNPYmplY3QAhZKEhIQITlNTdHJpbmcBlIQBK4HpAEFtb3VudDogUUFSIDEyLjUwIExvY2F0aW9uOiBTSE9QIHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4eHh4hoQCaUkBgekAkoSEhAxOU0RpY3Rpb25hcnkAlIQBaQCGhg==",
  },
  empty: {
    text: "",
    base64:
      "BAtzdHJlYW10eXBlZIHoA4QBQISEhBJOU0F0dHJpYnV0ZWRTdHJpbmcAhIQITlNPYmplY3QAhZKEhIQITlNTdHJpbmcBlIQBKwCGhg==",
  },
};

function fromBase64(base64: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64, "base64"));
}

test("decodes archives written by NSArchiver", () => {
  for (const { text, base64 } of Object.values(ARCHIVED)) {
    expect(decodeAttributedBody(fromBase64(base64))).toBe(text);
  }
});

test("the test helper encodes a plain string byte for byte as NSArchiver does", () => {
  for (const name of ["plain", "arabic", "long", "empty"] as const) {
    const { text, base64 } = ARCHIVED[name];
    expect(encodeAttributedBody(text)).toEqual(fromBase64(base64));
  }
});

test("decodes a text whose length needs four bytes", () => {
  const text = "y".repeat(70_000);
  expect(decodeAttributedBody(encodeAttributedBody(text))).toBe(text);
});

test("decodes a blob that is a view into a larger buffer", () => {
  const blob = encodeAttributedBody(`Balance ${"9".repeat(300)}`);
  const padded = new Uint8Array(blob.length + 7);
  padded.set(blob, 7);
  expect(decodeAttributedBody(padded.subarray(7))).toBe(`Balance ${"9".repeat(300)}`);
});

test("returns null for a blob that is not a readable archive", () => {
  const good = encodeAttributedBody("Your card was used at SHOP");
  const cut = good.subarray(0, good.indexOf(0x2b) + 10);

  const wrongSignature = good.slice();
  wrongSignature[2] = 0x74;

  const noString = good.slice();
  noString.set(Buffer.from("NSXtring"), Buffer.from(good).indexOf("NSString"));

  const badUtf8 = good.slice();
  badUtf8[good.indexOf(0x2b) + 2] = 0xff;

  const notALength = good.slice();
  notALength[good.indexOf(0x2b) + 1] = 0x85;

  for (const blob of [new Uint8Array(), cut, wrongSignature, noString, badUtf8, notALength]) {
    expect(decodeAttributedBody(blob)).toBeNull();
  }
  expect(decodeAttributedBody(new TextEncoder().encode("just some text"))).toBeNull();
});
