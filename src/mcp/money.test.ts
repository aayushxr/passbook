import { expect, test } from "bun:test";
import { toMajor, toMajorOrNull } from "./money.ts";

test("minor units become a decimal number in major units", () => {
  expect(toMajor(4500, "QAR")).toBe(45);
  expect(toMajor(4550, "QAR")).toBe(45.5);
  expect(toMajor(123456, "QAR")).toBe(1234.56);
  expect(toMajor(5, "QAR")).toBe(0.05);
  expect(toMajor(0, "QAR")).toBe(0);
});

test("the result is the number its decimal text names, with no rounding drift", () => {
  // 0.1 + 0.2 style sums would miss these. Reading the digits once does not.
  expect(toMajor(30, "QAR")).toBe(0.3);
  expect(toMajor(110, "QAR")).toBe(1.1);
  expect(toMajor(1005, "QAR")).toBe(10.05);
  expect(toMajor(900719925474099, "QAR")).toBe(9007199254740.99);
});

test("an overdrawn balance keeps its sign", () => {
  expect(toMajor(-12345, "QAR")).toBe(-123.45);
  expect(toMajor(-5, "QAR")).toBe(-0.05);
  expect(Object.is(toMajor(0, "QAR"), 0)).toBe(true);
});

test("uses the decimal places of the currency", () => {
  expect(toMajor(12345, "KWD")).toBe(12.345);
  expect(toMajor(7, "BHD")).toBe(0.007);
  expect(toMajor(12345, "JPY")).toBe(12345);
  expect(toMajor(12345, "USD")).toBe(123.45);
});

test("null stays null", () => {
  expect(toMajorOrNull(null, "QAR")).toBeNull();
  expect(toMajorOrNull(250, "QAR")).toBe(2.5);
});
