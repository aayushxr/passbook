// Balance arithmetic shared by account resolution and the chain walk. Integers only.

import type { Row } from "./rows.ts";

export interface Balance {
  minor: number;
  currency: string;
}

/** The chain allows one minor unit of rounding (SPEC 10.2). */
const TOLERANCE_MINOR = 1;

/** The balance an event leaves, or null when it is declined or prints none. */
export function balanceOf(row: Row): Balance | null {
  if (row.event.status === "declined" || row.event.balanceMinor === undefined) return null;
  return { minor: row.event.balanceMinor, currency: row.balanceCurrency };
}

/**
 * What `row` should leave after `previous`: less a debit, plus a credit. Available
 * credit on a credit card moves the same way. Null when the amount cannot be applied,
 * because there is none or it is in another currency than the balance.
 */
export function expectedAfter(previous: Balance, row: Row): number | null {
  const { amountMinor, currency, direction } = row.event;
  if (amountMinor === null) return null;
  if (currency !== previous.currency || row.balanceCurrency !== previous.currency) return null;
  return direction === "debit" ? previous.minor - amountMinor : previous.minor + amountMinor;
}

/** True when the event's amount turns `previous` into the event's balance. */
export function continues(previous: Balance, row: Row): boolean {
  const after = balanceOf(row);
  const expected = expectedAfter(previous, row);
  if (after === null || expected === null) return false;
  return Math.abs(after.minor - expected) <= TOLERANCE_MINOR;
}

/**
 * How far `after` is from where `row` should have left `previous`. Zero when the chain
 * holds, and also when the amount cannot be applied: such an event restarts the chain
 * at its own balance, since its effect in the account's currency is unknown.
 */
export function chainBreak(previous: Balance, row: Row, after: Balance): number {
  const expected = expectedAfter(previous, row);
  if (expected === null) return 0;
  const difference = after.minor - expected;
  return Math.abs(difference) <= TOLERANCE_MINOR ? 0 : difference;
}
