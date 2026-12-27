// Decimal places of currencies, and money as text turned into minor units without floating
// point (SPEC 4).

/** ISO 4217 currencies that do not have two decimal places. */
export const MINOR_UNIT_DIGITS: Record<string, number> = {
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

/** The most decimal places any currency has. */
export const MAX_MINOR_UNIT_DIGITS = 4;

/** How many decimal places a currency has. */
export function minorUnitDigits(currency: string): number {
  return MINOR_UNIT_DIGITS[currency] ?? 2;
}

/** `1,234.50`, `7724`, `.1`, and the same with a leading minus for an overdrawn balance. */
export const MONEY_PATTERN = String.raw`-?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)`;

const MONEY = new RegExp(`^${MONEY_PATTERN}$`);

/**
 * Minor units for an amount printed in a currency. Undefined when the text is not an
 * amount, or has more decimal places than the currency allows (SPEC 6.2).
 */
export function toMinorUnits(raw: string, currency: string): number | undefined {
  if (!MONEY.test(raw)) return undefined;
  const negative = raw.startsWith("-");
  const [whole = "", fraction = ""] = raw.replace(/[-,]/g, "").split(".");
  const digits = minorUnitDigits(currency);
  if (fraction.length > digits) return undefined;
  const minor = Number(whole + fraction.padEnd(digits, "0"));
  if (!Number.isSafeInteger(minor)) return undefined;
  return negative && minor !== 0 ? -minor : minor;
}

/**
 * Minor units that were read in the decimal places of one currency, as minor units of
 * another: 3300 for a bare "33" read as riyals is 33000 in dinars. Null when the other
 * currency has too few decimal places to hold the amount.
 */
export function rescale(minor: number, from: string, to: string): number | null {
  const shift = minorUnitDigits(to) - minorUnitDigits(from);
  const factor = 10 ** Math.abs(shift);
  if (shift < 0) return minor % factor === 0 ? minor / factor : null;
  return Number.isSafeInteger(minor * factor) ? minor * factor : null;
}
