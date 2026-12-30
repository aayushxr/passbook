import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { makeTransaction, type TempLedger, tempLedger } from "../ledger/testing.ts";
import type { Transaction } from "../types.ts";
import { BUILTIN_CATEGORIES, SHOP_WORDS, SHOPS } from "./builtin.ts";
import {
  addCategory,
  categorise,
  deleteCategory,
  listCategories,
  matchFor,
  noteTransaction,
  saveCategory,
  saveRule,
} from "./index.ts";
import { findShop, foldName, isShop } from "./match.ts";

const NOW = new Date("2026-03-31T10:00:00Z");
let own: TempLedger;
let db: Database;
beforeEach(() => {
  own = tempLedger();
  db = own.db;
});
afterEach(() => own.cleanup());

const decide = (over: Partial<Transaction>) => {
  const tx = makeTransaction("m1", over);
  const [row] = categorise(db, { accounts: [], cards: [], transactions: [tx] }).transactions;
  return [row?.categoryId, row?.categorySource];
};
const id = makeTransaction("m1").id;

describe("the shared list", () => {
  test("names a known category, is folded, and has nothing twice", () => {
    for (const { match, name, category } of SHOPS) {
      expect(foldName(match), match).toBe(match);
      expect(name.trim(), match).not.toBe("");
      expect(Object.keys(BUILTIN_CATEGORIES), match).toContain(category);
    }
    for (const { word, category } of SHOP_WORDS) {
      expect(foldName(word), word).toBe(word);
      expect(Object.keys(BUILTIN_CATEGORIES), word).toContain(category);
    }
    expect(new Set(SHOP_WORDS.map(({ word }) => word)).size).toBe(SHOP_WORDS.length);
    expect(new Set(SHOPS.map(({ match }) => match)).size).toBe(SHOPS.length);
  });

  test("finds a shop however the bank writes it", () => {
    for (const [printed, shop] of [
      ["LULU HYPERMARKET - DOHA 12", "LuLu"],
      ["MCDONALD'S", "McDonald's"],
      ["CYBS SNOONU TRADING", "Snoonu"],
      ["Tap*Keeta", "Keeta"],
      ["UBER *TRIP", "Uber"],
      ["UBER EATS", "Uber Eats"],
      ["ULUBER", undefined],
    ] as const) {
      expect(findShop(SHOPS, foldName(printed))?.name, printed).toBe(shop as string);
    }
  });
});

test("a name is folded", () => {
  expect(foldName("  Zebra-Cafe  0012 ")).toBe("zebra cafe");
  expect(foldName("ZEBRA ４２")).toBe("zebra");
  expect(foldName("7 11")).toBe("7");
  expect(foldName("مطعم ٣")).toBe("مطعم");
  expect(foldName("***")).toBe("");
});

test("a match is whole words, unless the bank cut a long name", () => {
  expect(isShop("zebra", "zebra cafe")).toBe(true);
  expect(isShop("zebra", "zebrafish")).toBe(false);
  expect(isShop("sample restaurant", "sample restaura")).toBe(false);
  expect(isShop("sample restaurant", "sample restauran")).toBe(true);
  expect(isShop("sample restauran", "sample restaurant doha")).toBe(true);
});

describe("deciding", () => {
  test("the user, then a rule, then the list, then the kind", () => {
    const tx = { merchant: "CARREFOUR" };
    expect(decide(tx)).toEqual(["groceries", "list"]);
    saveRule(db, { match: "carrefour", categoryId: "home" }, NOW);
    expect(decide(tx)).toEqual(["home", "rule"]);
    noteTransaction(db, id, { category: { id: "gifts" } }, NOW);
    expect(decide(tx)).toEqual(["gifts", "user"]);
    expect(decide({ kind: "fee" })[0]).toBe("gifts");
    noteTransaction(db, id, { category: "forget" }, NOW);
    expect(decide({ kind: "fee" })).toEqual(["fees", "kind"]);
    expect(decide({ merchant: "SAMPLE BANK ATM 3" })).toEqual(["cash", "list"]);
    expect(decide({ merchant: "Unknown" })).toEqual([null, null]);
  });

  test("a word in the name says what a shop is, even cut off", () => {
    expect(decide({ merchant: "Zebra Pharmacy 3" })).toEqual(["health", "list"]);
    expect(decide({ merchant: "GOLDEN ZEBRA RESTAURA" })).toEqual(["eating_out", "list"]);
    expect(decide({ merchant: "Zebra Resta" })).toEqual([null, null]);
    expect(decide({ kind: "transfer_out", counterparty: "Zebra Cafe" })[1]).toBe("kind");
  });

  test("no category is an answer too", () => {
    saveRule(db, { match: "carrefour", categoryId: null }, NOW);
    expect(decide({ merchant: "CARREFOUR" })).toEqual([null, "rule"]);
  });

  test("the longest rule wins", () => {
    saveRule(db, { match: "zebra", categoryId: "home" }, NOW);
    saveRule(db, { match: "zebra cafe", categoryId: "eating_out" }, NOW);
    expect(decide({ merchant: "Zebra Cafe Doha" })[0]).toBe("eating_out");
    expect(decide({ merchant: "Zebra Tools" })[0]).toBe("home");
  });

  test("a person is not looked up in the list, and has a rule when the user says so", () => {
    const paid = { kind: "transfer_out", counterparty: "Carrefour" } as const;
    expect(decide(paid)).toEqual(["transfers", "kind"]);
    saveRule(db, { match: "carrefour", categoryId: "home" }, NOW);
    expect(decide(paid)).toEqual(["home", "rule"]);
  });

  test("a gap, a declined row and a move of the user's own have none", () => {
    const merchant = "CARREFOUR";
    expect(decide({ merchant, status: "declined" })).toEqual([null, null]);
    expect(decide({ kind: "gap", status: "inferred" })).toEqual([null, null]);
    expect(decide({ kind: "transfer_out", internal: true })).toEqual([null, null]);
  });
});

test("the exclusion is independent of the note and category, even when a category goes", () => {
  const row = () =>
    categorise(db, {
      accounts: [],
      cards: [],
      transactions: [makeTransaction("m1")],
    }).transactions[0];
  const categoryId = addCategory(db, "Pets", NOW);
  noteTransaction(db, id, { category: { id: categoryId }, note: "For the cat" }, NOW);
  noteTransaction(db, id, { excluded: true }, NOW);
  expect(row()).toMatchObject({ categoryId, note: "For the cat", excluded: true });
  noteTransaction(db, id, { excluded: false }, NOW);
  expect(row()).toMatchObject({ categoryId, note: "For the cat", excluded: false });
  noteTransaction(db, id, { excluded: true }, NOW);
  noteTransaction(db, id, { note: null }, NOW);
  deleteCategory(db, categoryId);
  expect(row()).toMatchObject({ categoryId: null, note: null, excluded: true });
  noteTransaction(db, id, { excluded: false }, NOW);
  expect(row()?.excluded).toBe(false);
  expect(db.query("SELECT * FROM transaction_notes").all()).toEqual([]);
});

test("rows that cannot take a category can still be excluded", () => {
  const transactions = [
    makeTransaction("gap", { kind: "gap", status: "inferred" }),
    makeTransaction("declined", { status: "declined" }),
    makeTransaction("internal", { kind: "transfer_out", internal: true }),
    makeTransaction("payment", { kind: "card_payment" }),
  ];
  for (const tx of transactions) noteTransaction(db, tx.id, { excluded: true }, NOW);
  expect(categorise(db, { accounts: [], cards: [], transactions }).transactions).toEqual(
    transactions.map((tx) => ({ ...tx, excluded: true })),
  );
});

test("a rule starts from the shop, or from the whole name", () => {
  const match = (merchant: string) => matchFor(makeTransaction("m1", { merchant }));
  expect(match("CARREFOUR CITY 12")).toBe("carrefour");
  expect(match("Zebra Cafe 12")).toBe("zebra cafe");
});

test("a built-in category can be renamed, and one of the user's own deleted", () => {
  saveCategory(db, { id: "home", name: "House", hidden: true });
  const own = addCategory(db, "Pets", NOW);
  const list = listCategories(db);
  expect(list.find((c) => c.id === "home")).toMatchObject({ name: "House", hidden: true });
  expect(list.at(-1)).toEqual({ id: own, name: "Pets", hidden: false, builtin: false });

  saveRule(db, { match: "zebra", categoryId: own }, NOW);
  noteTransaction(db, id, { category: { id: own }, note: "For the cat" }, NOW);
  deleteCategory(db, own);
  expect(decide({ merchant: "Zebra" })).toEqual([null, null]);
  const [row] = categorise(db, {
    accounts: [],
    cards: [],
    transactions: [makeTransaction("m1")],
  }).transactions;
  expect(row?.note).toBe("For the cat");
});
