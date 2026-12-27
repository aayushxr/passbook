import { expect, test } from "bun:test";
import { QueryError } from "../ledger/queries.ts";
import { filterToMinor, minorUnitDigits, toMajor, toMajorOrNull } from "./money.ts";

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
  expect(minorUnitDigits("QAR")).toBe(2);
  expect(minorUnitDigits("KWD")).toBe(3);
  expect(minorUnitDigits("JPY")).toBe(0);
  expect(toMajor(12345, "KWD")).toBe(12.345);
  expect(toMajor(7, "BHD")).toBe(0.007);
  expect(toMajor(12345, "JPY")).toBe(12345);
  expect(toMajor(12345, "USD")).toBe(123.45);
});

test("null stays null", () => {
  expect(toMajorOrNull(null, "QAR")).toBeNull();
  expect(toMajorOrNull(250, "QAR")).toBe(2.5);
});

test("an amount filter becomes minor units by moving digits", () => {
  expect(filterToMinor("amount", 250)).toBe(25000);
  expect(filterToMinor("amount", 12.5)).toBe(1250);
  expect(filterToMinor("amount", 12.05)).toBe(1205);
  expect(filterToMinor("amount", 0.07)).toBe(7);
  expect(filterToMinor("amount", 0)).toBe(0);
  // Multiplying by 100 gives 1989.9999999999998 and 113.99999999999999 for these two.
  expect(filterToMinor("amount", 19.9)).toBe(1990);
  expect(filterToMinor("amount", 1.14)).toBe(114);
});

test("an amount filter that is not a plain amount is refused by name", () => {
  for (const bad of [-1, 1.234, 0.1 + 0.2, 1e21, 1e-7, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => filterToMinor("min_amount", bad)).toThrow(QueryError);
    expect(() => filterToMinor("min_amount", bad)).toThrow(/^min_amount must be an amount/);
  }
  // Too large to hold as whole minor units.
  expect(() => filterToMinor("max_amount", 9007199254740991)).toThrow(QueryError);
});
