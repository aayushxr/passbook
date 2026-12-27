// What is known about the whole history before any event is placed: what each account and
// card is, and the currency of each account (SPEC 10.1).

import { ConfigError, configKey } from "../config.ts";
import type { CardKind, Config, DeriveInput, PackFacts } from "../types.ts";
import { classify } from "./labels.ts";
import { type Row, splitId } from "./rows.ts";

export interface Known {
  config: Config;
  /** Deposit account ids per bank, from labels and from card links in config. */
  depositsByBank: Map<string, Set<string>>;
  /** What each card named by its last four digits is, or null when no text says. */
  bareCards: Map<string, CardKind | null>;
  isCreditCardAccount(id: string): boolean;
  /** The account config links the card to, unless the two cannot belong together. */
  configuredAccount(cardId: string, kind: CardKind | null): string | null;
  /** The account whose limit, and so whose balance, this one shares. Itself when none. */
  limitOf(accountId: string): string;
  /** The account's currency. `row` is an event on the account. */
  currencyOf(accountId: string, row: Row): string;
}

type Votes = Map<string, Map<string, number>>;

function vote(votes: Votes, id: string, currency: string): void {
  const counts = votes.get(id) ?? new Map<string, number>();
  counts.set(currency, (counts.get(currency) ?? 0) + 1);
  votes.set(id, counts);
}

/** The currency with the most votes. A tie goes to the pack's, then to the first seen. */
function mostVoted(counts: Map<string, number> | undefined, packCurrency: string | undefined) {
  const ranked = [...(counts ?? [])].sort(
    (a, b) => b[1] - a[1] || Number(b[0] === packCurrency) - Number(a[0] === packCurrency),
  );
  return ranked[0]?.[0];
}

export function survey(rows: Row[], { config, packs }: DeriveInput): Known {
  const packById = new Map<string, PackFacts>(packs.map((pack) => [pack.id, pack]));
  const depositsByBank = new Map<string, Set<string>>();
  const bareCards = new Map<string, CardKind | null>();
  const stated = new Map<string, Set<CardKind>>();
  const byBalance: Votes = new Map();
  const byAmount: Votes = new Map();

  const isCreditCardAccount = (id: string): boolean => {
    const { bank, label } = splitId(id, "");
    return classify(label, packById.get(bank))?.kind === "credit_card";
  };
  /**
   * A credit card prints its available limit, which is no deposit account's balance, and
   * a debit card's balance is no credit card's limit.
   */
  const configuredAccount = (cardId: string, kind: CardKind | null): string | null => {
    const account = config.cards[cardId]?.account;
    if (account === undefined) return null;
    if (kind !== null && isCreditCardAccount(account) !== (kind === "credit_card")) return null;
    return account;
  };
  const holders = new Map<string, string>();
  for (const [id, { sharesLimitWith }] of Object.entries(config.accounts)) {
    if (sharesLimitWith === undefined) continue;
    if (!isCreditCardAccount(id) || !isCreditCardAccount(sharesLimitWith)) {
      const key = configKey(["accounts", id, "shares_limit_with"]);
      throw new ConfigError(key, `config.toml: ${key} must join two credit card accounts`);
    }
    holders.set(id, sharesLimitWith);
  }
  const limitOf = (id: string): string => holders.get(id) ?? id;
  const addDeposit = (id: string, fallbackBank: string) => {
    const { bank } = splitId(id, fallbackBank);
    depositsByBank.set(bank, (depositsByBank.get(bank) ?? new Set()).add(id));
  };

  for (const { ids, event } of rows) {
    if (ids.bareCard === null) continue;
    const kinds = stated.get(ids.bareCard) ?? new Set();
    if (event.cardKind) kinds.add(event.cardKind);
    stated.set(ids.bareCard, kinds);
  }
  // Two cards can end in the same digits. Then the digits alone say nothing.
  for (const [id, kinds] of stated) {
    const [only] = kinds;
    bareCards.set(id, only !== undefined && kinds.size === 1 ? only : null);
  }

  for (const { ids, event, tx } of rows) {
    const { deposit, creditCard, debitCard, bareCard } = ids;
    if (deposit) addDeposit(deposit, tx.bank);
    const card = debitCard ?? bareCard;
    const kind = debitCard
      ? "debit_card"
      : (event.cardKind ?? bareCards.get(bareCard ?? "") ?? null);
    const linked = card === null ? null : configuredAccount(card, kind);
    if (linked && !isCreditCardAccount(linked)) addDeposit(linked, tx.bank);

    const named = deposit ?? creditCard ?? linked;
    if (named === null) continue;
    const account = limitOf(named);
    if (event.balanceCurrency) vote(byBalance, account, event.balanceCurrency);
    // A card can be used abroad, so what it was charged says nothing about the account.
    const namesCard = event.card !== undefined || creditCard !== null;
    if (!namesCard && event.amountMinor !== null && !event.currencyAssumed) {
      vote(byAmount, account, event.currency);
    }
  }

  const currencies = new Map<string, string>();
  return {
    config,
    depositsByBank,
    bareCards,
    isCreditCardAccount,
    configuredAccount,
    limitOf,
    currencyOf(id, row) {
      const accountId = limitOf(id);
      const settled = currencies.get(accountId);
      if (settled) return settled;
      const pack = packById.get(splitId(accountId, row.tx.bank).bank)?.currency;
      const currency =
        config.accounts[accountId]?.currency ??
        mostVoted(byBalance.get(accountId), pack) ??
        mostVoted(byAmount.get(accountId), pack) ??
        pack ??
        row.event.currency;
      currencies.set(accountId, currency);
      return currency;
    },
  };
}
