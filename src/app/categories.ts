// Categories and notes from the Mac app (SPEC 21).

import type { Database } from "bun:sqlite";
import {
  addCategory,
  type Category,
  deleteCategory,
  deleteRule,
  listCategories,
  listRules,
  matchFor,
  nameOf,
  noteTransaction,
  reachedBy,
  saveCategory,
  saveRule,
} from "../categories/index.ts";
import { foldName, isShop } from "../categories/match.ts";
import { getTransaction, transactionNames } from "../ledger/queries.ts";
import type { Paths } from "../paths.ts";
import { readLedger } from "../setup/read-ledger.ts";
import type { Transaction } from "../types.ts";
import { changeLedger } from "./change.ts";

export function categoryList(paths: Paths) {
  return readLedger(paths.ledgerDb, (db) => ({
    categories: listCategories(db),
    rules: listRules(db).map(({ match, categoryId }) => ({ match, category: categoryId })),
  }));
}

function categoryOf(db: Database, id: string): Category {
  const found = listCategories(db).find((category) => category.id === id);
  if (!found) throw new Error("this category is no longer there");
  return found;
}

function transactionOf(db: Database, id: string): Transaction {
  const found = getTransaction(db, id, { includeText: false });
  if (!found) throw new Error("this transaction is no longer there");
  return found;
}

/** Adds a category, or renames or hides one. */
export async function setCategory(
  change: { id: string | null; name: string; hidden: boolean },
  paths: Paths,
  now: Date,
): Promise<{ id: string }> {
  return changeLedger(paths, (db) => {
    const same = (name: string) => name.toLowerCase() === change.name.toLowerCase();
    if (listCategories(db).some(({ id, name }) => id !== change.id && same(name))) {
      throw new Error(`there is a category called "${change.name}" already`);
    }
    if (change.id === null) return { id: addCategory(db, change.name, now) };
    const { id } = categoryOf(db, change.id);
    saveCategory(db, { id, name: change.name, hidden: change.hidden });
    return { id };
  });
}

export async function removeCategory(id: string, paths: Paths): Promise<void> {
  await changeLedger(paths, (db) => {
    if (categoryOf(db, id).builtin) throw new Error("a built-in category can only be hidden");
    deleteCategory(db, id);
  });
}

/**
 * What a rule made from this transaction would match, and how many transactions it reaches.
 * `match` is what the user typed instead. It has to fit the transaction it is made from.
 */
export function rulePreview(id: string, match: string | null, paths: Paths) {
  return readLedger(paths.ledgerDb, (db) => {
    const tx = transactionOf(db, id);
    const wanted = match === null ? matchFor(tx) : foldName(match);
    const name = nameOf(tx);
    const fits = wanted !== null && wanted !== "" && name !== null && isShop(wanted, name);
    return {
      match: wanted,
      fits,
      count: fits ? reachedBy(wanted, transactionNames(db)).length : 0,
    };
  });
}

/** Puts a transaction in a category: with everything `match` reaches, or alone when null. */
export async function categoriseTransaction(
  change: { id: string; category: string | null; match: string | null },
  paths: Paths,
  now: Date,
): Promise<void> {
  await changeLedger(paths, (db) => {
    const tx = transactionOf(db, change.id);
    if (change.category !== null) categoryOf(db, change.category);
    if (change.match === null) {
      noteTransaction(db, tx.id, { category: { id: change.category } }, now);
      return;
    }
    const match = foldName(change.match);
    const name = nameOf(tx);
    if (match === "" || name === null || !isShop(match, name)) {
      throw new Error("that name does not fit this transaction");
    }
    saveRule(db, { match, categoryId: change.category }, now);
    // The rule is what was said last, so an earlier word about this one alone goes.
    noteTransaction(db, tx.id, { category: "forget" }, now);
  });
}

/** Forgets what was said about this transaction alone. */
export async function uncategoriseTransaction(id: string, paths: Paths, now: Date): Promise<void> {
  await changeLedger(paths, (db) => noteTransaction(db, id, { category: "forget" }, now));
}

export async function removeRule(match: string, paths: Paths): Promise<void> {
  await changeLedger(paths, (db) => {
    if (!deleteRule(db, match)) throw new Error("this rule is no longer there");
  });
}

export async function setNote(
  id: string,
  note: string | null,
  paths: Paths,
  now: Date,
): Promise<void> {
  await changeLedger(paths, (db) => {
    noteTransaction(db, transactionOf(db, id).id, { note }, now);
  });
}
