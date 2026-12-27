// The balance chain of each account, and the gap rows where it breaks (SPEC 10.2).

import type { Transaction } from "../types.ts";
import { type Balance, balanceOf, chainBreak } from "./balance.ts";
import { gapId, type Row } from "./rows.ts";

/** Two texts on one account that arrive this close together may have swapped places. */
const REORDER_WINDOW_MS = 120_000;

interface Link {
  row: Row;
  balance: Balance;
}

export interface Chains {
  /** Gap rows, keyed by the row each one comes before. */
  gaps: Map<Row, Transaction>;
  /** Each account's latest balance and the time of the event that printed it. */
  latest: Map<string, { balance: Balance; at: string }>;
}

function gapRow(accountId: string, before: Link, after: Link, difference: number): Transaction {
  return {
    id: gapId(accountId, before.row.tx.id, after.row.tx.id),
    messageGuid: null,
    bank: after.row.tx.bank,
    accountId,
    cardId: null,
    kind: "gap",
    direction: difference < 0 ? "debit" : "credit",
    status: "inferred",
    amountMinor: Math.abs(difference),
    currency: after.balance.currency,
    approximate: false,
    merchant: null,
    counterparty: null,
    balanceMinor: null,
    occurredAt: after.row.tx.occurredAt,
    valueDate: null,
    templateId: null,
    accountResolution: "chain",
    internal: false,
    windowStart: before.row.tx.occurredAt,
  };
}

/** Rows must already carry their account, and come in arrival order. */
export function buildChains(rows: Row[]): Chains {
  const byAccount = new Map<string, Link[]>();
  for (const row of rows) {
    const balance = balanceOf(row);
    if (row.tx.accountId === null || balance === null) continue;
    const links = byAccount.get(row.tx.accountId) ?? [];
    links.push({ row, balance });
    byAccount.set(row.tx.accountId, links);
  }

  const chains: Chains = { gaps: new Map(), latest: new Map() };
  const holds = (from: Link, to: Link) => chainBreak(from.balance, to.row, to.balance) === 0;

  for (const [accountId, links] of byAccount) {
    let previous = links[0];
    if (previous === undefined) continue;
    let i = 1;
    while (i < links.length) {
      const current = links[i];
      if (current === undefined) break;
      const difference = chainBreak(previous.balance, current.row, current.balance);
      const next = links[i + 1];
      const swapped =
        difference !== 0 &&
        next !== undefined &&
        Math.abs(next.row.receivedMs - current.row.receivedMs) <= REORDER_WINDOW_MS &&
        holds(previous, next) &&
        holds(next, current);
      if (swapped) {
        // The true order is previous, next, current. Both hold, so there is no gap.
        i += 2;
      } else {
        if (difference !== 0) {
          chains.gaps.set(current.row, gapRow(accountId, previous, current, difference));
        }
        i += 1;
      }
      previous = current;
    }
    chains.latest.set(accountId, { balance: previous.balance, at: previous.row.tx.occurredAt });
  }
  return chains;
}
