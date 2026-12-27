// Money between the ledger's minor units and the major units the tools speak (SPEC 12).
// Both directions move digits. Nothing here multiplies or divides an amount.

import { QueryError } from "../ledger/queries.ts";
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

/** Amount filters are read with this many decimal places, whatever the currency. */
const FILTER_DIGITS = 2;

/**
 * An amount filter in major units as minor units. A filter names no currency, so it is
 * read with two decimal places, which is right for QAR and for most others. `name` is
 * the tool input, for the error message.
 */
export function filterToMinor(name: string, major: number): number {
  // The shortest text that reads back as the same number, so 12.5 is "12.5".
  const match = /^(\d+)(?:\.(\d+))?$/.exec(String(major));
  const [, whole = "", fraction = ""] = match ?? [];
  const minor = Number(whole + fraction.padEnd(FILTER_DIGITS, "0"));
  if (!match || fraction.length > FILTER_DIGITS || !Number.isSafeInteger(minor)) {
    throw new QueryError(
      `${name} must be an amount of zero or more with at most two decimal places, like 250 or 12.5`,
    );
  }
  return minor;
}
