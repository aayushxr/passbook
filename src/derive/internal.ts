// Pairs the two sides of a move between the user's own accounts (SPEC 10.3).

import type { ExplainedGaps, Transaction, TransactionKind } from "../types.ts";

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
 * is that whole window and the other side may fall anywhere inside it. Two gap rows only
 * pair as a card payment that sent no text at all, see `silentCardPayments`.
 *
 * Each row pairs once. Pairs of two real rows are taken before pairs with a gap row,
 * and nearer pairs before farther ones.
 *
 * A gap row that turns out to be one side of a card payment gets the kind `card_payment`.
 * Its status stays `inferred`. Rows can be paired again after a statement is laid over
 * them, so such a row starts as a gap each time.
 *
 * What the user said a gap was has the last word, so a gap in `explained` pairs with nothing.
 * `spans` holds the rows whose time is only known roughly, each with the stretch it is in.
 */
export function markInternal(
  transactions: Transaction[],
  isCreditCard: (accountId: string) => boolean,
  explained: ExplainedGaps = new Map(),
  spans: ReadonlyMap<Transaction, { start: number; end: number }> = new Map(),
): void {
  const groups = new Map<string, { debits: Side[]; credits: Side[] }>();
  transactions.forEach((tx, index) => {
    if (tx.status === "inferred") tx.kind = "gap";
    if (!MOVES.has(tx.kind)) return;
    if (tx.accountId === null || tx.amountMinor === null) return;
    if (tx.status === "inferred" && explained.get(tx.id) === tx.amountMinor) return;
    // A declined payment and one the statement does not have moved nothing. A possible
    // duplicate leaves it to the statement's own row.
    if (tx.status === "declined" || tx.status === "not_on_statement") return;
    if (tx.possibleDuplicate && tx.source !== "statement") return;
    const span = spans.get(tx);
    const end = span?.end ?? Date.parse(tx.occurredAt);
    const start =
      span?.start ?? (tx.windowStart === null ? end : Math.min(end, Date.parse(tx.windowStart)));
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

  const isCardPayment = (debit: Side, credit: Side) =>
    !isCreditCard(debit.tx.accountId ?? "") && isCreditCard(credit.tx.accountId ?? "");
  const paired = new Set<Transaction>();
  const pair = (debit: Side, credit: Side) => {
    const named = isCardPayment(debit, credit);
    for (const side of [debit, credit]) {
      side.tx.internal = true;
      if (named && isGap(side)) side.tx.kind = "card_payment";
      paired.add(side.tx);
    }
  };
  for (const { debit, credit } of pairs) {
    if (!paired.has(debit.tx) && !paired.has(credit.tx)) pair(debit, credit);
  }

  for (const { debits, credits } of groups.values()) {
    const left = (side: Side) => isGap(side) && !paired.has(side.tx);
    for (const [debit, credit] of silentCardPayments(
      debits.filter(left),
      credits.filter(left),
      isCardPayment,
    )) {
      pair(debit, credit);
    }
  }
}

/**
 * Card payments that sent no text on either side: a gap out of a deposit account and a gap
 * of the same amount into a credit card at the same bank, whose windows overlap. Equal
 * amounts can be chance, so a gap with more than one possible other side is left alone.
 */
function silentCardPayments(
  debits: Side[],
  credits: Side[],
  isCardPayment: (debit: Side, credit: Side) => boolean,
): [Side, Side][] {
  const fits = (debit: Side, credit: Side) =>
    debit.tx.bank === credit.tx.bank &&
    isCardPayment(debit, credit) &&
    debit.start <= credit.end &&
    credit.start <= debit.end;
  return debits.flatMap((debit): [Side, Side][] => {
    const [credit, ...others] = credits.filter((each) => fits(debit, each));
    if (credit === undefined || others.length > 0) return [];
    return debits.filter((each) => fits(each, credit)).length === 1 ? [[debit, credit]] : [];
  });
}
