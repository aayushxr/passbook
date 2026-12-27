import { expect, test } from "bun:test";
import { minorUnitDigits, rescale, toMinorUnits } from "./money.ts";

test("reads the forms a bank prints", () => {
  expect(toMinorUnits("1,234.50", "QAR")).toBe(123450);
  expect(toMinorUnits("7724", "QAR")).toBe(772400);
  expect(toMinorUnits(".1", "QAR")).toBe(10);
  expect(toMinorUnits("0.07", "QAR")).toBe(7);
  expect(toMinorUnits("98,855.00", "QAR")).toBe(9885500);
  expect(toMinorUnits("1,234,567", "QAR")).toBe(123456700);
});

test("keeps the sign of an overdrawn balance", () => {
  expect(toMinorUnits("-828.17", "QAR")).toBe(-82817);
  expect(Object.is(toMinorUnits("-0.00", "QAR"), 0)).toBe(true);
});

test("uses the decimal places of the currency", () => {
  expect(minorUnitDigits("QAR")).toBe(2);
  expect(minorUnitDigits("KWD")).toBe(3);
  expect(minorUnitDigits("JPY")).toBe(0);
  expect(toMinorUnits("12.345", "KWD")).toBe(12345);
  expect(toMinorUnits("12.5", "KWD")).toBe(12500);
  expect(toMinorUnits("1,200", "JPY")).toBe(1200);
});

test("refuses more decimal places than the currency has", () => {
  expect(toMinorUnits("12.345", "QAR")).toBeUndefined();
  expect(toMinorUnits("12.0", "JPY")).toBeUndefined();
  expect(toMinorUnits("0.0001", "KWD")).toBeUndefined();
});

test("refuses text that is not an amount", () => {
  for (const raw of ["", "12.", "1,23", "12,34.00", "1.2.3", "QAR", "1 000", "+5", "--5"]) {
    expect(toMinorUnits(raw, "QAR")).toBeUndefined();
  }
});

test("refuses an amount too large to hold exactly", () => {
  expect(toMinorUnits("99999999999999999999", "QAR")).toBeUndefined();
});

test("never rounds through floating point", () => {
  expect(toMinorUnits("0.29", "QAR")).toBe(29);
  expect(toMinorUnits("1.15", "QAR")).toBe(115);
  expect(toMinorUnits("8,111.10", "QAR")).toBe(811110);
});

test("minor units move between currencies with different decimal places", () => {
  expect(rescale(3300, "QAR", "USD")).toBe(3300);
  expect(rescale(3300, "QAR", "KWD")).toBe(33000);
  expect(rescale(-3300, "QAR", "JPY")).toBe(-33);
  expect(rescale(3350, "QAR", "JPY")).toBeNull();
  expect(rescale(Number.MAX_SAFE_INTEGER, "QAR", "KWD")).toBeNull();
});
