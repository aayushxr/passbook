// Gives every transaction its category (SPEC 21). What the user said is a source of truth, like
// the notes about gaps. The rest is worked out again on every rebuild.

import type { Database } from "bun:sqlite";
import { sha256 } from "../text.ts";
import type { DeriveOutput, Transaction, TransactionKind } from "../types.ts";
import { BUILTIN_CATEGORIES, SHOP_WORDS, SHOPS } from "./builtin.ts";
import { findShop, foldName, hasWord, isShop } from "./match.ts";

export interface Category {
  id: string;
  name: string;
  hidden: boolean;
  /** False for one the user added. */
  builtin: boolean;
}

/** What the user said about a shop or a person. A null category stops the search. */
export interface CategoryRule {
  match: string;
  categoryId: string | null;
}

/** What the user said about one transaction. */
export interface TransactionNote {
  transactionId: string;
  /** Undefined when nothing was said about the category. Null is "no category". */
  categoryId: string | null | undefined;
  note: string | null;
  excluded: boolean;
}

export interface TransactionEdit {
  category?: { id: string | null } | "forget";
  note?: string | null;
  excluded?: boolean;
}

/** Kinds that have a category without anyone saying so. */
const BY_KIND: Partial<Record<TransactionKind, string>> = {
  fee: "fees",
  cash_withdrawal: "cash",
  transfer_out: "transfers",
  transfer_in: "transfers",
  salary: "income",
};

/** Kinds whose other side is a shop, so that a person is never looked up in the shared list. */
const AT_A_SHOP: ReadonlySet<TransactionKind> = new Set(["purchase", "refund"]);

// ---------------------------------------------------------------- what the user said

/** The built-in categories in their order, with the user's changes, and then the user's own. */
export function listCategories(db: Database): Category[] {
  const saved = new Map(
    db
      .query<{ id: string; name: string; hidden: number }, []>(
        "SELECT id, name, hidden FROM categories ORDER BY name COLLATE NOCASE, id",
      )
      .all()
      .map(({ id, name, hidden }) => [id, { id, name, hidden: hidden !== 0 }]),
  );
  const builtin = Object.entries(BUILTIN_CATEGORIES).map(([id, name]) => ({
    ...(saved.get(id) ?? { id, name, hidden: false }),
    builtin: true,
  }));
  const own = [...saved.values()].filter(({ id }) => !Object.hasOwn(BUILTIN_CATEGORIES, id));
  return [...builtin, ...own.map((category) => ({ ...category, builtin: false }))];
}

export function listRules(db: Database): CategoryRule[] {
  return db
    .query<CategoryRule, []>(
      "SELECT match, category_id AS categoryId FROM category_rules ORDER BY match",
    )
    .all();
}

function listTransactionNotes(db: Database): TransactionNote[] {
  return db
    .query<
      {
        transaction_id: string;
        category_id: string | null;
        sets_category: number;
        note: string | null;
        excluded: number;
      },
      []
    >("SELECT transaction_id, category_id, sets_category, note, excluded FROM transaction_notes")
    .all()
    .map((r) => ({
      transactionId: r.transaction_id,
      categoryId: r.sets_category === 0 ? undefined : r.category_id,
      note: r.note,
      excluded: r.excluded !== 0,
    }));
}

/** Adds a category and returns its id, which no other category ever had. */
export function addCategory(db: Database, name: string, now: Date): string {
  const id = `own_${sha256(`${name}|${now.toISOString()}|${crypto.randomUUID()}`).slice(0, 8)}`;
  saveCategory(db, { id, name, hidden: false });
  return id;
}

export function saveCategory(db: Database, category: Omit<Category, "builtin">): void {
  db.query("INSERT OR REPLACE INTO categories (id, name, hidden) VALUES (?, ?, ?)").run(
    category.id,
    category.name,
    category.hidden ? 1 : 0,
  );
}

/** Deletes a category of the user's own, and everything they put in it is decided again. */
export function deleteCategory(db: Database, id: string): void {
  db.query("DELETE FROM category_rules WHERE category_id = ?").run(id);
  db.query(
    "UPDATE transaction_notes SET category_id = NULL, sets_category = 0 WHERE category_id = ?",
  ).run(id);
  db.run("DELETE FROM transaction_notes WHERE sets_category = 0 AND note IS NULL AND excluded = 0");
  db.query("DELETE FROM categories WHERE id = ?").run(id);
}

export function saveRule(db: Database, { match, categoryId }: CategoryRule, now: Date): void {
  db.query(
    "INSERT OR REPLACE INTO category_rules (match, category_id, created_at) VALUES (?, ?, ?)",
  ).run(match, categoryId, now.toISOString());
}

/** False when there is none. */
export function deleteRule(db: Database, match: string): boolean {
  return db.query("DELETE FROM category_rules WHERE match = ?").run(match).changes > 0;
}

/** Changes what is said about one transaction. A field that is left out stays as it was. */
export function noteTransaction(
  db: Database,
  id: string,
  change: TransactionEdit,
  now: Date,
): void {
  const old = listTransactionNotes(db).find(({ transactionId }) => transactionId === id);
  const excluded = change.excluded ?? old?.excluded ?? false;
  const note = change.note === undefined ? (old?.note ?? null) : change.note;
  const categoryId =
    change.category === undefined
      ? old?.categoryId
      : change.category === "forget"
        ? undefined
        : change.category.id;
  db.query("DELETE FROM transaction_notes WHERE transaction_id = ?").run(id);
  if (note === null && categoryId === undefined && !excluded) return;
  db.query(
    `INSERT INTO transaction_notes (transaction_id, category_id, sets_category, note, excluded, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    categoryId ?? null,
    categoryId === undefined ? 0 : 1,
    note,
    excluded ? 1 : 0,
    now.toISOString(),
  );
}

// ---------------------------------------------------------------- deciding

type Named = Pick<Transaction, "merchant" | "counterparty" | "statementName">;

/** The name a rule is compared with, or null when the bank gave none. */
export function nameOf(tx: Named): string | null {
  const folded = foldName(tx.merchant ?? tx.counterparty ?? tx.statementName ?? "");
  return folded === "" ? null : folded;
}

/** What a rule for this transaction's shop would match, before the user changes it. */
export function matchFor(tx: Named & Pick<Transaction, "kind">): string | null {
  const name = nameOf(tx);
  if (name === null || !AT_A_SHOP.has(tx.kind)) return name;
  const shop = findShop(SHOPS, name);
  // A name that was cut off is shorter than the shop's own, and is the safer one to keep.
  return shop && name.startsWith(shop.match) ? shop.match : name;
}

/** The transactions a rule would reach. */
export function reachedBy<T extends Named>(match: string, transactions: T[]): T[] {
  return transactions.filter((tx) => {
    const name = nameOf(tx);
    return name !== null && isShop(match, name);
  });
}

/** Money that has no category: nobody knows what it was, or it went nowhere. */
export const hasNoCategory = (tx: Transaction) =>
  tx.status === "inferred" || tx.status === "declined" || tx.internal || tx.kind === "card_payment";

/** Lays the categories and notes over the rows. */
export function categorise(db: Database, out: DeriveOutput): DeriveOutput {
  const rules = listRules(db);
  const notes = new Map(listTransactionNotes(db).map((note) => [note.transactionId, note]));
  const transactions = out.transactions.map((tx): Transaction => {
    const said = notes.get(tx.id);
    const name = nameOf(tx);
    const shop = name !== null && AT_A_SHOP.has(tx.kind) ? findShop(SHOPS, name) : undefined;
    const row = {
      ...tx,
      shop: shop?.name ?? null,
      note: said?.note ?? null,
      excluded: said?.excluded ?? false,
    };
    const decided = (categoryId: string | null, source: Transaction["categorySource"]) => ({
      ...row,
      categoryId,
      categorySource: source,
    });
    if (hasNoCategory(tx)) return decided(null, null);
    if (said?.categoryId !== undefined) return decided(said.categoryId, "user");
    const rule = name === null ? undefined : findShop(rules, name);
    if (rule) return decided(rule.categoryId, "rule");
    if (shop) return decided(shop.category, "list");
    const word =
      name !== null && AT_A_SHOP.has(tx.kind)
        ? SHOP_WORDS.find((entry) => hasWord(entry.word, name))
        : undefined;
    if (word) return decided(word.category, "list");
    const byKind = BY_KIND[tx.kind];
    return byKind === undefined ? decided(null, null) : decided(byKind, "kind");
  });
  return { ...out, transactions };
}
