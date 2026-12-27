// What an event does to a balance, in the currency of an account. Integers only.

import { rescale } from "../money.ts";
import type { Row } from "./rows.ts";

/**
 * The event's amount in minor units of `currency`. Null when it has none or it is in
 * another currency. An amount printed without a currency is in the account's.
 */
export function amountIn(row: Row, currency: string): number | null {
  const { amountMinor, currency: own, currencyAssumed } = row.event;
  if (amountMinor === null) return null;
  if (currencyAssumed) return rescale(amountMinor, own, currency);
  return own === currency ? amountMinor : null;
}

/** The amount as a change to the balance: a debit lowers it and a credit raises it. */
export function changeIn(row: Row, currency: string): number | null {
  const amount = amountIn(row, currency);
  if (amount === null) return null;
  return row.event.direction === "debit" ? -amount : amount;
}

/**
 * The balance the event printed, in minor units of `currency`. Null when it printed none
 * or one in another currency. A balance printed without a currency is in the account's.
 */
export function balanceIn(row: Row, currency: string): number | null {
  const { balanceMinor, balanceCurrency } = row.event;
  if (balanceMinor === undefined) return null;
  if (balanceCurrency !== undefined) return balanceCurrency === currency ? balanceMinor : null;
  return row.packCurrency === null ? null : rescale(balanceMinor, row.packCurrency, currency);
}
