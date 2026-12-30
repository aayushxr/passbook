// Changes to categories, rules and notes, for the Mac app, the API and MCP (SPEC 21).

import type { Database } from "bun:sqlite";
import {
  addCategory,
  type Category,
  deleteCategory,
  deleteRule,
  hasNoCategory,
  listCategories,
  matchFor,
  nameOf,
  noteTransaction,
  reachedBy,
  saveCategory,
  saveRule,
} from "../categories/index.ts";
import { foldName, isShop } from "../categories/match.ts";
import { getTransaction, NotFoundError, QueryError, transactionNames } from "../ledger/queries.ts";
import type { Paths } from "../paths.ts";
import { readLedger } from "../setup/read-ledger.ts";
import type { DeriveOutput, Transaction } from "../types.ts";
import { changeLedger, type EditContext } from "./change.ts";

function categoryOf(db: Database, id: string): Category {
  const found = listCategories(db).find((category) => category.id === id);
  if (!found) throw new NotFoundError("this category is no longer there");
  return found;
}

/** Refuses to put something in a category that is not there. */
function checkCategory(db: Database, id: string | null): void {
  if (id !== null && !listCategories(db).some((category) => category.id === id)) {
    throw new QueryError("that category is no longer there");
  }
}

function transactionOf(db: Database, id: string): Transaction {
  const found = getTransaction(db, id, { includeText: false });
  if (!found) throw new NotFoundError("this transaction is no longer there");
  return found;
}

function checkName(db: Database, wanted: string, own: string | null): void {
  const same = (name: string) => name.toLowerCase() === wanted.toLowerCase();
  if (listCategories(db).some(({ id, name }) => id !== own && same(name))) {
    throw new QueryError(`there is a category called "${wanted}" already`);
  }
}

export async function createCategory(name: string, context: EditContext): Promise<Category> {
  return changeLedger(context, (db) => {
    checkName(db, name, null);
    return categoryOf(db, addCategory(db, name, context.now));
  });
}

/** Renames or hides a category. A field that is left out stays as it was. */
export async function updateCategory(
  id: string,
  change: { name?: string; hidden?: boolean },
  context: EditContext,
): Promise<Category> {
  return changeLedger(context, (db) => {
    const { name, hidden } = categoryOf(db, id);
    if (change.name !== undefined) checkName(db, change.name, id);
    saveCategory(db, { id, name: change.name ?? name, hidden: change.hidden ?? hidden });
    return categoryOf(db, id);
  });
}

/** Deletes a category of the user's own, and returns what it was. */
export async function removeCategory(id: string, context: EditContext): Promise<Category> {
  return changeLedger(context, (db) => {
    const category = categoryOf(db, id);
    if (category.builtin) throw new QueryError("a built-in category can only be hidden");
    deleteCategory(db, id);
    return category;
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

/** Puts a transaction, and everything else `match` reaches, in a category. */
export async function categoriseShop(
  change: { id: string; category: string | null; match: string },
  context: EditContext,
): Promise<void> {
  await changeLedger(context, (db) => {
    const tx = transactionOf(db, change.id);
    checkCategory(db, change.category);
    const match = foldName(change.match);
    const name = nameOf(tx);
    if (match === "" || name === null || !isShop(match, name)) {
      throw new QueryError("that name does not fit this transaction");
    }
    saveRule(db, { match, categoryId: change.category }, context.now);
    // The rule is what was said last, so an earlier word about this one alone goes.
    noteTransaction(db, tx.id, { category: "forget" }, context.now);
  });
}

/**
 * Changes what is said about one transaction alone: its category, or to forget that, and its
 * note. A field that is left out stays as it was.
 */
export async function updateTransaction(
  id: string,
  change: { category?: { id: string | null } | "forget"; note?: string | null },
  context: EditContext,
): Promise<void> {
  await changeLedger(context, (db) => {
    const tx = transactionOf(db, id);
    if (typeof change.category === "object") {
      checkCategory(db, change.category.id);
      if (hasNoCategory(tx)) {
        throw new QueryError(
          "a gap, a declined row, a card payment and a move between the user's own accounts " +
            "have no category",
        );
      }
    }
    noteTransaction(db, id, change, context.now);
  });
}

export interface RuleChange {
  /** The folded name the rule is kept under. */
  match: string;
  /** How many transactions have another category now, or have it for another reason. */
  changed: number;
}

/** Saves a rule for every transaction `match` fits, of which there has to be one. */
export async function setRule(
  change: { match: string; category: string | null },
  context: EditContext,
): Promise<RuleChange> {
  return changeRule(context, (db) => {
    checkCategory(db, change.category);
    const match = foldName(change.match);
    if (match === "" || reachedBy(match, transactionNames(db)).length === 0) {
      throw new QueryError("no transaction has a name that fits this rule");
    }
    saveRule(db, { match, categoryId: change.category }, context.now);
    return match;
  });
}

export async function removeRule(match: string, context: EditContext): Promise<RuleChange> {
  return changeRule(context, (db) => {
    // As it is listed first, because folding a folded name can take a little more off.
    const found = [match, foldName(match)].find((name) => deleteRule(db, name));
    if (found === undefined) throw new NotFoundError("this rule is no longer there");
    return found;
  });
}

/** Runs a change to one rule, which returns its name, and counts the rows it moved. */
async function changeRule(
  context: EditContext,
  change: (db: Database) => string,
): Promise<RuleChange> {
  let before: ReturnType<typeof transactionNames> = [];
  let after: DeriveOutput["transactions"] = [];
  const match = await changeLedger(
    context,
    (db) => {
      before = transactionNames(db);
      return change(db);
    },
    ({ transactions }) => {
      after = transactions;
    },
  );
  const now = new Map(after.map((tx) => [tx.id, tx]));
  const moved = reachedBy(match, before).filter(({ id, categoryId, categorySource }) => {
    const tx = now.get(id);
    return tx && (tx.categoryId !== categoryId || tx.categorySource !== categorySource);
  });
  return { match, changed: moved.length };
}
