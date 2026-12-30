// What the user said about a gap (SPEC 20). Like the messages and the statements, these notes
// are a source of truth: a rebuild reads them, and only the user changes them.

import type { Database } from "bun:sqlite";
import { isExternalDebit, listTransactions } from "../ledger/queries.ts";
import { AT_A_SHOP } from "../statements/reconcile.ts";
import { localDate, startOfDayUtc } from "../time.ts";
import type {
  Account,
  DeriveOutput,
  Direction,
  EventKind,
  GapNote,
  Transaction,
} from "../types.ts";

/** What a gap can be named, by where its money went. */
export const GAP_KINDS: Record<Direction, readonly EventKind[]> = {
  debit: ["purchase", "cash_withdrawal", "transfer_out", "fee", "card_payment"],
  credit: ["refund", "transfer_in", "salary", "credit", "card_payment"],
};

/** How long before a gap the purchase it belongs to can have been. */
const LINK_DAYS = 14;

interface NoteRecord {
  gap_id: string;
  amount_minor: number;
  kind: EventKind | null;
  name: string | null;
  happened_on: string | null;
  purchase_id: string | null;
}

/** Every note, in the order they were made. */
export function listNotes(db: Database): GapNote[] {
  return db
    .query<NoteRecord, []>("SELECT * FROM gap_notes ORDER BY created_at, gap_id")
    .all()
    .map((r) => ({
      gapId: r.gap_id,
      amountMinor: r.amount_minor,
      is:
        r.purchase_id === null
          ? { kind: r.kind ?? "debit", name: r.name, happenedOn: r.happened_on }
          : { purchaseId: r.purchase_id },
    }));
}

/** Saves a note in place of an earlier one. The caller rebuilds in the same transaction. */
export function saveNote(db: Database, { gapId, amountMinor, is }: GapNote, now: Date): void {
  const named = "kind" in is ? is : null;
  db.query(
    `INSERT OR REPLACE INTO gap_notes
       (gap_id, amount_minor, kind, name, happened_on, purchase_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    gapId,
    amountMinor,
    named?.kind ?? null,
    named?.name ?? null,
    named?.happenedOn ?? null,
    "purchaseId" in is ? is.purchaseId : null,
    now.toISOString(),
  );
}

/** Forgets what was said about a gap, or every gap added to a purchase. False for none. */
export function deleteNotes(db: Database, id: string): boolean {
  return (
    db.query("DELETE FROM gap_notes WHERE gap_id = ?1 OR purchase_id = ?1").run(id).changes > 0
  );
}

/** Below zero for money that came back. */
const added = (gap: Transaction): number =>
  gap.direction === "debit" ? (gap.amountMinor ?? 0) : -(gap.amountMinor ?? 0);

/**
 * Whether a gap can be part of a purchase: on the same account, or on a card with the same
 * limit, in the same currency, and leaving something of the purchase. A statement has the
 * last word on an amount, so a purchase it settled takes nothing.
 */
export function canTake(
  purchase: Transaction,
  gap: Transaction,
  accounts: ReadonlyMap<string | null, Pick<Account, "limitId">>,
): boolean {
  const limit = accounts.get(gap.accountId)?.limitId ?? null;
  return (
    purchase.kind === "purchase" &&
    isExternalDebit(purchase) &&
    purchase.source === "text" &&
    purchase.currency === gap.currency &&
    purchase.amountMinor !== null &&
    purchase.amountMinor + added(gap) > 0 &&
    (purchase.accountId === gap.accountId ||
      (limit !== null && accounts.get(purchase.accountId)?.limitId === limit))
  );
}

/**
 * Lays the notes over the derived rows. A note whose gap is gone or has another amount, or
 * whose purchase can no longer take it, does nothing, so the gap shows again if there is one.
 */
export function explainGaps(out: DeriveOutput, notes: GapNote[], timezone: string): DeriveOutput {
  if (notes.length === 0) return out;
  const transactions = out.transactions.map((tx) => ({ ...tx }));
  const rows = new Map(transactions.map((tx) => [tx.id, tx]));
  const accounts = new Map(out.accounts.map((account) => [account.id, account]));
  const gone = new Set<Transaction>();
  for (const { gapId, amountMinor, is } of notes) {
    const gap = rows.get(gapId);
    if (gap?.kind !== "gap" || gap.amountMinor !== amountMinor) continue;
    if ("purchaseId" in is) {
      const purchase = rows.get(is.purchaseId);
      if (!purchase || !canTake(purchase, gap, accounts)) continue;
      purchase.amountMinor = (purchase.amountMinor ?? 0) + added(gap);
      purchase.addedMinor = (purchase.addedMinor ?? 0) + added(gap);
      gone.add(gap);
      continue;
    }
    gap.kind = is.kind;
    gap.status = "posted";
    gap.source = "manual";
    gap[AT_A_SHOP.has(is.kind) ? "merchant" : "counterparty"] = is.name;
    if (is.happenedOn !== null) {
      // The start of that day, or the nearest time inside the window.
      const end = gap.occurredAt;
      const [, middle = end] = [
        gap.windowStart ?? end,
        startOfDayUtc(is.happenedOn, timezone),
        end,
      ].sort();
      gap.occurredAt = middle;
    }
  }
  return { ...out, transactions: transactions.filter((tx) => !gone.has(tx)) };
}

/** The purchases a gap could be part of, the newest first. */
export function purchasesFor(
  db: Database,
  gap: Transaction,
  accounts: (Pick<Account, "limitId"> & { id: string })[],
  timezone: string,
): Transaction[] {
  const day = 24 * 60 * 60 * 1000;
  const date = (time: string, days: number) =>
    localDate(new Date(Date.parse(time) + days * day).toISOString(), timezone);
  const byId = new Map<string | null, Pick<Account, "limitId">>(accounts.map((a) => [a.id, a]));
  const found: Transaction[] = [];
  let cursor: string | undefined;
  do {
    const page = listTransactions(db, {
      timezone,
      startDate: date(gap.windowStart ?? gap.occurredAt, -LINK_DAYS),
      endDate: date(gap.occurredAt, 1),
      kinds: ["purchase"],
      limit: 100,
      cursor,
    });
    found.push(...page.transactions.filter((tx) => canTake(tx, gap, byId)));
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return found;
}
