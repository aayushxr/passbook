// Derives accounts, cards and transactions from matched events, pack labels and config
// (SPEC 10). A pure function: no I/O, and the same input always gives the same rows.

import { ConfigError, configKey } from "../config.ts";
import { toMinorUnits } from "../money.ts";
import type { Account, Card, Config, DeriveInput, DeriveOutput, Transaction } from "../types.ts";
import { amountIn, balanceIn } from "./balance.ts";
import { markInternal } from "./internal.ts";
import { survey } from "./known.ts";
import { linkCards, walk } from "./resolve.ts";
import { type Row, readRows, splitId } from "./rows.ts";

function byId(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Puts the event's balance on its transaction, and gives money that was printed without a
 * currency the account's, or the pack's when there is no account.
 */
function setMoney(row: Row, accountCurrency: string | null): void {
  const { event, tx } = row;
  if (accountCurrency !== null && event.currencyAssumed) {
    const amount = amountIn(row, accountCurrency);
    if (amount !== null) {
      tx.amountMinor = amount;
      tx.currency = accountCurrency;
    }
  }
  const currency = event.balanceCurrency ?? accountCurrency ?? row.packCurrency;
  if (currency === null) return;
  tx.balanceMinor = balanceIn(row, currency);
  tx.balanceCurrency = tx.balanceMinor === null ? null : currency;
}

function creditLimit(config: Config, id: string, currency: string): number | null {
  const limit = config.accounts[id]?.creditLimit;
  if (limit === undefined) return null;
  const minor = toMinorUnits(limit, currency);
  if (minor === undefined) {
    const key = configKey(["accounts", id, "credit_limit"]);
    throw new ConfigError(
      key,
      `config.toml: ${key} is too large or has more decimal places than ${currency} allows`,
    );
  }
  return minor;
}

export function derive(input: DeriveInput): DeriveOutput {
  const { config } = input;
  const rows = readRows(input);
  const known = survey(rows, input);

  // Card links first, since they decide which events move which balance. Then the events
  // again, now that every card's account is settled.
  const links = linkCards(rows, known);
  const { order, resolved, gaps, chains } = walk(rows, links, known);

  const transactions: Transaction[] = [];
  for (const row of order) {
    const { accountId, resolution } = resolved.get(row) ?? { accountId: null, resolution: "none" };
    row.tx.accountId = accountId;
    row.tx.accountResolution = resolution;
    setMoney(row, accountId === null ? null : known.currencyOf(accountId, row));
    const gap = gaps.get(row);
    if (gap) transactions.push(gap);
    transactions.push(row.tx);
  }
  markInternal(transactions, (id) => known.isCreditCardAccount(id), input.explained);

  const shared = new Set(
    Object.values(config.accounts).flatMap(({ sharesLimitWith }) => sharesLimitWith ?? []),
  );

  // An account exists once an event names it or resolves to it.
  const accounts = new Map<string, Account>();
  const seen = (id: string, row: Row) => {
    const at = row.tx.occurredAt;
    const account = accounts.get(id);
    if (account === undefined) {
      const holder = known.limitOf(id);
      const latest = chains.get(holder)?.latest;
      const currency = known.currencyOf(id, row);
      accounts.set(id, {
        id,
        ...splitId(id, row.tx.bank),
        kind: known.isCreditCardAccount(id) ? "credit_card" : "deposit",
        currency,
        nickname: config.accounts[id]?.nickname ?? null,
        creditLimitMinor: creditLimit(config, holder, currency),
        limitId: shared.has(holder) ? holder : null,
        balanceMinor: latest?.minor ?? null,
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
    const { deposit, creditCard, debitCard, bareCard } = row.ids;
    const { bank } = row.tx;
    for (const id of new Set([deposit, creditCard, row.tx.accountId])) {
      if (id !== null) seen(id, row);
    }
    if (creditCard) {
      cards.set(creditCard, {
        id: creditCard,
        bank,
        label: row.labels.creditCard ?? "",
        kind: "credit_card",
        accountId: creditCard,
        linkSource: "self",
      });
    }
    const other = debitCard ?? bareCard;
    if (other) {
      const link = links.get(other);
      cards.set(other, {
        id: other,
        bank,
        label: row.labels.debitCard ?? row.labels.bareCard ?? "",
        kind: debitCard ? "debit_card" : (known.bareCards.get(other) ?? null),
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
