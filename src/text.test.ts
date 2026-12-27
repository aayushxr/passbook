import { expect, test } from "bun:test";
import { normalise, openingKey, senderKey, shapeHash } from "./text.ts";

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

test("shapeHash ignores the digits of any script", () => {
  expect(shapeHash("رمزك هو ١٢٣٤٥٦")).toBe(shapeHash("رمزك هو ٦٥٤٣٢١"));
  expect(shapeHash("رمزك هو ١٢٣٤٥٦")).toBe(shapeHash("رمزك هو 123456"));
});

test("openingKey reads an amount as one number, however it is written", () => {
  const key = openingKey("QAR 45 was spent at Shop");
  for (const amount of ["1,234.50", "7,724", ".10", "-828.17", "١٬٢٣٤٫٥٠"]) {
    expect(openingKey(`QAR ${amount} was spent at Shop`)).toBe(key);
  }
  expect(openingKey("QAR45, spent")).toBe(openingKey("QAR1,045.5, spent"));
});
