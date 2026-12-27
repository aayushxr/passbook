// Which account each event belongs to, and which account each debit card draws on
// (SPEC 10.1).

import type { AccountResolution, CardLinkSource, Config } from "../types.ts";
import { type Balance, balanceOf, continues } from "./balance.ts";
import { type Row, splitId } from "./rows.ts";

export interface CardLink {
  accountId: string | null;
  source: CardLinkSource;
}

export interface Resolved {
  accountId: string | null;
  resolution: AccountResolution;
}

/** What is known about the whole history before any event is resolved. */
export interface Known {
  config: Config;
  /** Deposit account ids per bank, from labels and from card links in config. */
  depositsByBank: Map<string, Set<string>>;
  /** Ids of credit card accounts. Every other account is a deposit account. */
  creditCardAccounts: Set<string>;
}

const NONE: Resolved = { accountId: null, resolution: "none" };

/** A debit card links to the account with at least this many continuations. */
const MIN_CONTINUATIONS = 3;
/** And at least this many times the runner-up's. */
const LEAD_OVER_RUNNER_UP = 2;

/**
 * Walks the events in order, keeping each deposit account's last known balance, and
 * resolves every event.
 *
 * A debit card missing from `links` is one whose link is still to be inferred. Its
 * events resolve to no account, but each one that continues a deposit account's balance
 * is reported through `onContinuation` and moves that balance on, so that a run of card
 * purchases keeps continuing the same account.
 */
export function resolveAccounts(
  rows: Row[],
  links: Map<string, CardLink>,
  known: Known,
  onContinuation?: (cardId: string, accountId: string) => void,
): Resolved[] {
  const balances = new Map<string, Balance>();

  const continued = (row: Row): string[] => {
    const ids: string[] = [];
    for (const [id, balance] of balances) {
      if (splitId(id, row.tx.bank).bank === row.tx.bank && continues(balance, row)) ids.push(id);
    }
    return ids;
  };

  const unlabelled = (row: Row): Resolved => {
    const bank = row.tx.bank;
    const chained = continued(row);
    const [only] = chained;
    if (only !== undefined && chained.length === 1) return { accountId: only, resolution: "chain" };
    const fallback = known.config.banks[bank]?.defaultAccount;
    if (fallback) {
      const accountId = fallback.startsWith(`${bank}:`) ? fallback : `${bank}:${fallback}`;
      return { accountId, resolution: "default" };
    }
    const deposits = [...(known.depositsByBank.get(bank) ?? [])];
    const [sole] = deposits;
    if (sole !== undefined && deposits.length === 1) return { accountId: sole, resolution: "sole" };
    return NONE;
  };

  const resolve = (row: Row, after: Balance | null): Resolved => {
    const { deposit, creditCard, debitCard, bareCard } = row.ids;
    if (deposit) return { accountId: deposit, resolution: "label" };
    if (creditCard) return { accountId: creditCard, resolution: "label" };
    if (debitCard) {
      const link = links.get(debitCard);
      if (link === undefined) {
        for (const id of continued(row)) {
          onContinuation?.(debitCard, id);
          if (after) balances.set(id, after);
        }
        return NONE;
      }
      return link.accountId ? { accountId: link.accountId, resolution: "card_link" } : NONE;
    }
    if (bareCard) return NONE;
    return unlabelled(row);
  };

  return rows.map((row) => {
    const after = balanceOf(row);
    const resolved = resolve(row, after);
    const { accountId } = resolved;
    if (after && accountId && !known.creditCardAccounts.has(accountId)) {
      balances.set(accountId, after);
    }
    return resolved;
  });
}

function winner(counts: Map<string, number> | undefined): CardLink {
  const ranked = [...(counts ?? [])].sort((a, b) => b[1] - a[1]);
  const [top, runnerUp] = ranked;
  if (
    top !== undefined &&
    top[1] >= MIN_CONTINUATIONS &&
    top[1] >= LEAD_OVER_RUNNER_UP * (runnerUp?.[1] ?? 0)
  ) {
    return { accountId: top[0], source: "chain" };
  }
  return { accountId: null, source: "none" };
}

/** The link of every debit card the events name: from config, else from the chain. */
export function linkCards(rows: Row[], known: Known): Map<string, CardLink> {
  const cardIds = new Set<string>();
  for (const row of rows) if (row.ids.debitCard) cardIds.add(row.ids.debitCard);

  const links = new Map<string, CardLink>();
  for (const id of cardIds) {
    const accountId = known.config.cards[id]?.account;
    if (accountId) links.set(id, { accountId, source: "config" });
  }

  const counts = new Map<string, Map<string, number>>();
  resolveAccounts(rows, links, known, (cardId, accountId) => {
    const perAccount = counts.get(cardId) ?? new Map<string, number>();
    perAccount.set(accountId, (perAccount.get(accountId) ?? 0) + 1);
    counts.set(cardId, perAccount);
  });

  for (const id of cardIds) if (!links.has(id)) links.set(id, winner(counts.get(id)));
  return links;
}
