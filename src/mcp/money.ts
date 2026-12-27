// The ledger's minor units as the major units the tools speak (SPEC 12). Digits are moved.
// Nothing here multiplies or divides an amount.

import { minorUnitDigits } from "../money.ts";

/**
 * Minor units as a decimal number in major units: 123450 in QAR is 1234.5. The digits
 * are placed around the decimal point as text, and the text is read once as a number.
 */
export function toMajor(minor: number, currency: string): number {
  const digits = minorUnitDigits(currency);
  const text = String(Math.abs(minor)).padStart(digits + 1, "0");
  const split = text.length - digits;
  const sign = minor < 0 ? "-" : "";
  const fraction = digits > 0 ? `.${text.slice(split)}` : "";
  return Number(`${sign}${text.slice(0, split)}${fraction}`);
}

/** `toMajor`, keeping null for an amount the ledger does not have. */
export function toMajorOrNull(minor: number | null, currency: string): number | null {
  return minor === null ? null : toMajor(minor, currency);
}
