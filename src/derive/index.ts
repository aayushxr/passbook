// Derives accounts, cards and transactions from matched events, pack labels and config
// (SPEC 10). A pure function: no I/O, and the same input always gives the same rows.

import type { Account, Card, DeriveInput, DeriveOutput, Transaction } from "../types.ts";
import { buildChains } from "./chain.ts";
import { markInternal } from "./internal.ts";
import { type Known, linkCards, resolveAccounts } from "./resolve.ts";
import { type Row, readRows, splitId } from "./rows.ts";

function byId(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function add(map: Map<string, Set<string>>, key: string, value: string): void {
  const set = map.get(key) ?? new Set<string>();
  set.add(value);
  map.set(key, set);
}

/** Everything the resolution needs to know about the whole history up front. */
function survey(rows: Row[], input: DeriveInput): Known {
  const known: Known = {
    config: input.config,
    depositsByBank: new Map(),
    creditCardAccounts: new Set(),
  };
  for (const row of rows) if (row.ids.creditCard) known.creditCardAccounts.add(row.ids.creditCard);
  for (const row of rows) {
    const { deposit, debitCard } = row.ids;
    if (deposit) add(known.depositsByBank, row.tx.bank, deposit);
    const linked = debitCard ? input.config.cards[debitCard]?.account : undefined;
    if (linked && !known.creditCardAccounts.has(linked)) {
      add(known.depositsByBank, splitId(linked, row.tx.bank).bank, linked);
    }
  }
  return known;
}

export function derive(input: DeriveInput): DeriveOutput {
  const rows = readRows(input);
  const known = survey(rows, input);

  // Card links first, since they decide which events move which balance. Then the
  // events again, now that every card's account is settled.
  const links = linkCards(rows, known);
  resolveAccounts(rows, links, known).forEach((resolved, i) => {
    const row = rows[i];
    if (row === undefined) return;
    row.tx.accountId = resolved.accountId;
    row.tx.accountResolution = resolved.resolution;
  });

  const chains = buildChains(rows);
  const transactions: Transaction[] = [];
  for (const row of rows) {
    const gap = chains.gaps.get(row);
    if (gap) transactions.push(gap);
    transactions.push(row.tx);
  }
  markInternal(transactions);

  // An account exists once an event names it or resolves to it.
  const accounts = new Map<string, Account>();
  const seen = (id: string, row: Row) => {
    const at = row.tx.occurredAt;
    const account = accounts.get(id);
    if (account === undefined) {
      const latest = chains.latest.get(id);
      accounts.set(id, {
        id,
        ...splitId(id, row.tx.bank),
        kind: known.creditCardAccounts.has(id) ? "credit_card" : "deposit",
        currency: latest?.balance.currency ?? row.balanceCurrency,
        nickname: input.config.accounts[id]?.nickname ?? null,
        creditLimitMinor: input.config.accounts[id]?.creditLimitMinor ?? null,
        balanceMinor: latest?.balance.minor ?? null,
        balanceAt: latest?.at ?? null,
        firstSeenAt: at,
        lastSeenAt: at,
      });
      return;
    }
    if (Date.parse(at) < Date.parse(account.firstSeenAt)) account.firstSeenAt = at;
    if (Date.parse(at) > Date.parse(account.lastSeenAt)) account.lastSeenAt = at;
  };

  const cards = new Map<string, Card>();
  for (const row of rows) {
    const { deposit, creditCard, debitCard } = row.ids;
    for (const id of new Set([deposit, creditCard, row.tx.accountId])) {
      if (id !== null) seen(id, row);
    }
    if (creditCard) {
      cards.set(creditCard, {
        id: creditCard,
        bank: row.tx.bank,
        label: row.labels.creditCard ?? "",
        kind: "credit_card",
        accountId: creditCard,
        linkSource: "self",
      });
    }
    if (debitCard) {
      const link = links.get(debitCard);
      cards.set(debitCard, {
        id: debitCard,
        bank: row.tx.bank,
        label: row.labels.debitCard ?? "",
        kind: "debit_card",
        accountId: link?.accountId ?? null,
        linkSource: link?.source ?? "none",
      });
    }
  }

  return {
    accounts: [...accounts.values()].sort(byId),
    cards: [...cards.values()].sort(byId),
    transactions,
  };
}
