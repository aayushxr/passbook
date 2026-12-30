// The balance chain of one account (SPEC 10.2). Account resolution walks the chains and
// asks them which events fit, so both always see the events in one order.

import type { Transaction } from "../types.ts";
import { balanceIn, changeIn } from "./balance.ts";
import { gapId, type Row } from "./rows.ts";

/** Two texts on one account that arrive this close together may have swapped places. */
export const REORDER_WINDOW_MS = 120_000;

/** The chain allows one minor unit of rounding. */
const TOLERANCE_MINOR = 1;

/** An event since the last stated balance that stated none itself. */
interface Carried {
  row: Row;
  /** What it does to the balance. Null when that is unknown. */
  change: number | null;
  /** True when the account is a fallback and not something the text shows. */
  guess: boolean;
}

export interface Added {
  /** The money that moved without a text before this event, if any. */
  gap: Transaction | null;
  /** An earlier event that turned out to come after this one. */
  late: Row | null;
}

function sum(anchor: number, carried: Carried[]): number | null {
  let total = anchor;
  for (const { change } of carried) {
    if (change === null) return null;
    total += change;
  }
  return total;
}

export class Chain {
  /** The last balance the bank stated for this account, and the event that stated it. */
  #stated: { row: Row; minor: number } | null = null;
  #carried: Carried[] = [];

  constructor(
    readonly accountId: string,
    readonly currency: string,
  ) {}

  get latest(): { minor: number; at: string } | null {
    return this.#stated && { minor: this.#stated.minor, at: this.#stated.row.tx.occurredAt };
  }

  clone(): Chain {
    const copy = new Chain(this.accountId, this.currency);
    copy.#stated = this.#stated;
    copy.#carried = [...this.#carried];
    return copy;
  }

  /**
   * How the event's balance follows from the last stated one, or null when it does not.
   * The events carried in between count, except in two cases: the last of them may have
   * arrived just before this one and happened after it, and one placed here by a guess
   * may belong to another account.
   */
  #fit(row: Row): { late: Carried | null } | null {
    const after = balanceIn(row, this.currency);
    const change = changeIn(row, this.currency);
    if (this.#stated === null || after === null || change === null) return null;
    const { minor } = this.#stated;
    const holds = (carried: Carried[]) => {
      const before = sum(minor, carried);
      return before !== null && Math.abs(after - before - change) <= TOLERANCE_MINOR;
    };
    if (holds(this.#carried)) return { late: null };
    const last = this.#carried.at(-1);
    if (
      last &&
      Math.abs(row.receivedMs - last.row.receivedMs) <= REORDER_WINDOW_MS &&
      holds(this.#carried.slice(0, -1))
    ) {
      return { late: last };
    }
    return holds(this.#carried.filter((entry) => !entry.guess)) ? { late: null } : null;
  }

  /** True when the event's amount turns the balance before it into the balance it states. */
  fits(row: Row): boolean {
    return this.#fit(row) !== null;
  }

  /** The money missing before this event. Zero when it fits, or when nobody can tell. */
  #missing(row: Row): number {
    const after = balanceIn(row, this.currency);
    const change = changeIn(row, this.currency);
    const before = this.#stated && sum(this.#stated.minor, this.#carried);
    if (after === null || change === null || before === null || this.fits(row)) return 0;
    return after - before - change;
  }

  /** True when adding the event now would make a gap. */
  breaks(row: Row): boolean {
    return this.#missing(row) !== 0;
  }

  /**
   * Adds an event that was not declined. One whose effect in the account's currency is
   * unknown makes no gap: the chain starts again at the next stated balance.
   */
  add(row: Row, guess: boolean): Added {
    const minor = balanceIn(row, this.currency);
    if (minor === null) {
      this.#carried.push({ row, change: changeIn(row, this.currency), guess });
      return { gap: null, late: null };
    }
    const late = this.#fit(row)?.late ?? null;
    const missing = this.#missing(row);
    const gap = this.#stated && missing !== 0 ? this.#gapRow(this.#stated.row, row, missing) : null;
    this.#stated = { row, minor };
    this.#carried = late ? [late] : [];
    return { gap, late: late?.row ?? null };
  }

  #gapRow(before: Row, after: Row, missing: number): Transaction {
    return {
      id: gapId(this.accountId, before.tx.id, after.tx.id),
      messageGuid: null,
      bank: after.tx.bank,
      accountId: this.accountId,
      cardId: null,
      kind: "gap",
      direction: missing < 0 ? "debit" : "credit",
      status: "inferred",
      amountMinor: Math.abs(missing),
      currency: this.currency,
      approximate: false,
      merchant: null,
      counterparty: null,
      balanceMinor: null,
      balanceCurrency: null,
      reference: null,
      occurredAt: after.tx.occurredAt,
      valueDate: null,
      templateId: null,
      accountResolution: "chain",
      internal: false,
      windowStart: before.tx.occurredAt,
      source: "text",
      postedOn: null,
      textAmountMinor: null,
      textCurrency: null,
      foreignAmountMinor: null,
      foreignCurrency: null,
      statementName: null,
      possibleDuplicate: false,
      addedMinor: null,
      feeId: null,
      feeMinor: null,
      feeOf: null,
      categoryId: null,
      categorySource: null,
      shop: null,
      note: null,
      excluded: false,
    };
  }
}
