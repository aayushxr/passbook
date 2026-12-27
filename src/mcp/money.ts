// Money between the ledger's minor units and the major units the tools speak (SPEC 12).
// Both directions move digits. Nothing here multiplies or divides an amount.

import { QueryError } from "../ledger/queries.ts";

/**
 * ISO 4217 currencies that do not have two decimal places. The pack engine holds the
 * same list for reading amounts, and the two must agree.
 */
const MINOR_UNIT_DIGITS: Record<string, number> = {
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  UYI: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
  CLF: 4,
  UYW: 4,
};

/** How many decimal places a currency has. */
export function minorUnitDigits(currency: string): number {
  return MINOR_UNIT_DIGITS[currency] ?? 2;
}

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
