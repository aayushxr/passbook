// Pairs the two sides of a move between the user's own accounts (SPEC 10.3).

import type { Transaction, TransactionKind } from "../types.ts";

const PAIR_WINDOW_MS = 10 * 60 * 1000;

/**
 * What a move between two accounts can look like. Money spent at a merchant, taken out in
 * cash or charged by the bank went to someone else, whatever another account shows.
 */
const MOVES: ReadonlySet<TransactionKind> = new Set([
  "transfer_out",
  "transfer_in",
  "card_payment",
  "debit",
  "credit",
  "gap",
]);

interface Side {
  tx: Transaction;
  index: number;
  /** When the money moved. A gap row only knows a window, so `start` is before `end`. */
  start: number;
  end: number;
}

interface Pair {
  debit: Side;
  credit: Side;
  distance: number;
  inferred: boolean;
}

function isGap(side: Side): boolean {
  return side.tx.kind === "gap";
}

/**
 * Sets `internal` on both rows of every pair. A pair is a debit and a credit of the
 * same amount and currency on two different accounts, at most ten minutes apart, each of
 * a kind that can be such a move.
 *
 * A gap row's money moved somewhere between the events on each side of it, so its time
 * is that whole window and the other side may fall anywhere inside it. Two gap rows
 * never pair, since neither has an observed time.
 *
 * Each row pairs once. Pairs of two real rows are taken before pairs with a gap row,
 * and nearer pairs before farther ones.
 */
export function markInternal(transactions: Transaction[]): void {
  const groups = new Map<string, { debits: Side[]; credits: Side[] }>();
  transactions.forEach((tx, index) => {
    if (!MOVES.has(tx.kind)) return;
    if (tx.accountId === null || tx.amountMinor === null || tx.status === "declined") return;
    const end = Date.parse(tx.occurredAt);
    const start = tx.windowStart === null ? end : Math.min(end, Date.parse(tx.windowStart));
    const key = `${tx.currency}|${tx.amountMinor}`;
    const group = groups.get(key) ?? { debits: [], credits: [] };
    (tx.direction === "debit" ? group.debits : group.credits).push({ tx, index, start, end });
    groups.set(key, group);
  });

  const pairs: Pair[] = [];
  for (const { debits, credits } of groups.values()) {
    for (const debit of debits) {
      for (const credit of credits) {
        if (debit.tx.accountId === credit.tx.accountId) continue;
        if (isGap(debit) && isGap(credit)) continue;
        const distance = Math.max(0, debit.start - credit.end, credit.start - debit.end);
        if (distance <= PAIR_WINDOW_MS) {
          pairs.push({ debit, credit, distance, inferred: isGap(debit) || isGap(credit) });
        }
      }
    }
  }

  pairs.sort(
    (a, b) =>
      Number(a.inferred) - Number(b.inferred) ||
      a.distance - b.distance ||
      a.debit.index - b.debit.index ||
      a.credit.index - b.credit.index,
  );

  const paired = new Set<Transaction>();
  for (const { debit, credit } of pairs) {
    if (paired.has(debit.tx) || paired.has(credit.tx)) continue;
    debit.tx.internal = true;
    credit.tx.internal = true;
    paired.add(debit.tx).add(credit.tx);
  }
}
