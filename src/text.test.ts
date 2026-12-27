import { expect, test } from "bun:test";
import { normalise, senderKey, shapeHash } from "./text.ts";

test("normalise collapses whitespace and line endings", () => {
  expect(normalise("  Amount:  QAR 12\r\nLocation: SHOP  \r\n")).toBe(
    "Amount: QAR 12 Location: SHOP",
  );
});

test("senderKey ignores case and spaces", () => {
  expect(senderKey("Cb SMS")).toBe("cbsms");
  expect(senderKey("cb sms")).toBe(senderKey("cbsms"));
});

test("shapeHash ignores digits and spacing but not words", () => {
  expect(shapeHash("Your OTP is 123456")).toBe(shapeHash("Your  OTP is 654321\r\n"));
  expect(shapeHash("Your OTP is 123456")).not.toBe(shapeHash("Your PIN is 123456"));
  expect(shapeHash("x")).toHaveLength(16);
});
