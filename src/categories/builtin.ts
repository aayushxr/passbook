// The categories every passbook starts with, and the shared list of shops (SPEC 21.1, 21.3).

import qa from "../../categories/qa.yaml" with { type: "text" };

export const BUILTIN_CATEGORIES: Readonly<Record<string, string>> = {
  groceries: "Groceries",
  eating_out: "Eating out",
  transport: "Transport",
  fuel: "Fuel",
  shopping: "Shopping",
  home: "Home",
  bills: "Bills",
  health: "Health",
  education: "Education",
  travel: "Travel",
  entertainment: "Entertainment",
  subscriptions: "Subscriptions",
  family: "Family",
  gifts: "Gifts and charity",
  fees: "Bank fees",
  cash: "Cash",
  transfers: "Transfers",
  income: "Income",
};

export interface Shop {
  match: string;
  name: string;
  category: string;
}

/** A word in a shop's name that says what it sells. */
export interface ShopWord {
  word: string;
  category: string;
}

// Checked by a test and not here, because it is part of the binary.
const entries = Bun.YAML.parse(qa) as (Shop | ShopWord)[];
export const SHOPS = entries.filter((entry) => "match" in entry);
export const SHOP_WORDS = entries.filter((entry) => "word" in entry);
