// Which account each event belongs to, which account each card draws on, and the order the
// events happened in (SPEC 10.1, 10.2). One walk settles all three, because each depends
// on the balances the others leave behind.

import type { AccountResolution, CardLinkSource, Transaction } from "../types.ts";
import { Chain, REORDER_WINDOW_MS } from "./chain.ts";
import type { Known } from "./known.ts";
import type { Row } from "./rows.ts";

export interface CardLink {
  accountId: string | null;
  source: CardLinkSource;
}

export interface Resolved {
  accountId: string | null;
  resolution: AccountResolution;
}

export interface Walk {
  /** Every row, in arrival order but for the texts that swapped places. */
  order: Row[];
  resolved: Map<Row, Resolved>;
  /** Gap rows, keyed by the row each one comes before. */
  gaps: Map<Row, Transaction>;
  /** Keyed by `Known.limitOf`, so cards on one limit share a chain. */
  chains: Map<string, Chain>;
}

const NONE: Resolved = { accountId: null, resolution: "none" };

/** A card links to the account with at least this many continuations. */
const MIN_CONTINUATIONS = 3;
/** And at least this many times the runner-up's. */
const LEAD_OVER_RUNNER_UP = 2;

/** An event is `open` when only the balances can say which account it is on. */
type Place = { open: false; resolved: Resolved } | { open: true; card: string | null };

const placed = (accountId: string | null, resolution: AccountResolution): Place => ({
  open: false,
  resolved: accountId === null ? NONE : { accountId, resolution },
});

/** The account comes from config or from there being only one, not from the text. */
const isGuess = ({ resolution }: Resolved): boolean =>
  resolution === "default" || resolution === "sole";

/**
 * Walks the events in order, keeping each account's balance chain, and resolves every
 * event.
 *
 * A card missing from `links` is one whose link is still to be inferred. Its events
 * resolve to no account, but each one that continues a deposit account's balance is
 * reported through `onContinuation` and moves that balance on, so that a run of card
 * purchases keeps continuing the same account.
 */
export function walk(
  rows: Row[],
  links: Map<string, CardLink>,
  known: Known,
  onContinuation?: (cardId: string, accountId: string) => void,
): Walk {
  const order = [...rows];
  const resolved = new Map<Row, Resolved>();
  const gaps = new Map<Row, Transaction>();
  const chains = new Map<string, Chain>();

  /** The bank's default account, or its only one, for an event no balance can place. */
  const fallback = (row: Row): Resolved => {
    const { bank } = row.tx;
    const { event } = row;
    // A balance printed in another currency than the account's is some other account's.
    const canBe = (id: string) =>
      event.balanceCurrency === undefined || event.balanceCurrency === known.currencyOf(id, row);
    const configured = known.config.banks[bank]?.defaultAccount;
    if (configured) {
      const accountId = configured.startsWith(`${bank}:`) ? configured : `${bank}:${configured}`;
      return canBe(accountId) ? { accountId, resolution: "default" } : NONE;
    }
    const [sole, ...others] = known.depositsByBank.get(bank) ?? [];
    if (sole === undefined || others.length > 0 || !canBe(sole)) return NONE;
    return { accountId: sole, resolution: "sole" };
  };

  const placeCard = (row: Row, card: string): Place => {
    const kind = row.ids.debitCard
      ? "debit_card"
      : (row.event.cardKind ?? known.bareCards.get(card) ?? null);
    const link = links.get(card);
    // The available limit a credit card prints is never a deposit account's balance.
    if (link === undefined) {
      return kind === "credit_card" ? placed(null, "none") : { open: true, card };
    }
    const { accountId } = link;
    if (accountId && kind && known.isCreditCardAccount(accountId) !== (kind === "credit_card")) {
      return placed(null, "none");
    }
    return placed(accountId, "card_link");
  };

  const place = (row: Row): Place => {
    const { deposit, creditCard, debitCard, bareCard } = row.ids;
    if (deposit) return placed(deposit, "label");
    if (creditCard) return placed(creditCard, "label");
    const card = debitCard ?? bareCard;
    if (card) return placeCard(row, card);
    const { event } = row;
    // Money that reached a credit card the text does not name. It is on no deposit account.
    if (event.kind === "card_payment" && event.direction === "credit") return placed(null, "none");
    const states = event.balanceMinor !== undefined && event.amountMinor !== null;
    if (states && event.status !== "declined") return { open: true, card: null };
    return { open: false, resolved: fallback(row) };
  };

  /** The chains of the bank's deposit accounts, which are the ones an open event can be on. */
  const candidates = (row: Row): Chain[] =>
    [...(known.depositsByBank.get(row.tx.bank) ?? [])].flatMap((id) => chains.get(id) ?? []);

  /** Whether `next` then `row` both hold on the chain. */
  const swapHolds = (chain: Chain, row: Row, next: Row, guess: boolean): boolean => {
    const trial = chain.clone();
    if (next.event.balanceMinor !== undefined && !trial.fits(next)) return false;
    trial.add(next, guess);
    return trial.fits(row);
  };

  /**
   * The next event on one of the row's accounts, when the row breaks the balance as it
   * stands and the two hold the other way round.
   */
  const swapPartner = (at: number, row: Row): Row | null => {
    if (row.event.status === "declined") return null;
    const own = place(row);
    let tried: Chain[];
    if (own.open) {
      tried = candidates(row);
      if (tried.some((chain) => chain.fits(row))) return null;
    } else {
      const chain = chains.get(known.limitOf(own.resolved.accountId ?? ""));
      if (!chain?.breaks(row)) return null;
      tried = [chain];
    }

    const partners = new Set<Row>();
    for (const chain of tried) {
      for (const next of order.slice(at + 1)) {
        if (next.receivedMs - row.receivedMs > REORDER_WINDOW_MS) break;
        if (next.event.status === "declined") continue;
        const other = place(next);
        const isOnChain = other.open
          ? candidates(next).includes(chain)
          : known.limitOf(other.resolved.accountId ?? "") === chain.accountId;
        if (!isOnChain) continue;
        const guess = !other.open && isGuess(other.resolved);
        if (swapHolds(chain, row, next, guess)) {
          partners.add(next);
          break;
        }
        // An event known to be on the account is the next one. An open one may not be.
        if (!other.open) break;
      }
    }
    const [partner] = partners;
    return partner !== undefined && partners.size === 1 ? partner : null;
  };

  const addTo = (chain: Chain, accountId: string, row: Row, guess: boolean): void => {
    const { gap, late } = chain.add(row, guess);
    // On a shared limit the gap goes with the card whose text showed it.
    if (gap) gaps.set(row, { ...gap, accountId });
    if (late) {
      order.splice(order.lastIndexOf(late), 1);
      order.splice(order.lastIndexOf(row) + 1, 0, late);
    }
  };

  const settle = (row: Row): Resolved => {
    const own = place(row);
    if (own.open && own.card !== null) {
      for (const chain of candidates(row).filter((candidate) => candidate.fits(row))) {
        onContinuation?.(own.card, chain.accountId);
        addTo(chain, chain.accountId, row, false);
      }
      return NONE;
    }
    let result: Resolved;
    if (own.open) {
      const [only, ...others] = candidates(row).filter((chain) => chain.fits(row));
      result =
        only !== undefined && others.length === 0
          ? { accountId: only.accountId, resolution: "chain" }
          : fallback(row);
    } else {
      result = own.resolved;
    }
    const { accountId } = result;
    if (accountId === null || row.event.status === "declined") return result;
    const holder = known.limitOf(accountId);
    const chain = chains.get(holder) ?? new Chain(holder, known.currencyOf(holder, row));
    chains.set(holder, chain);
    addTo(chain, accountId, row, isGuess(result));
    return result;
  };

  // `order` changes under the walk, but only among the rows around the current one: a
  // partner moves to just before it, and a late event to just after it.
  for (let at = 0; at < order.length; at++) {
    const row = order[at];
    if (row === undefined) break;
    const partner = swapPartner(at, row);
    if (partner) {
      order.splice(order.indexOf(partner, at), 1);
      order.splice(at, 0, partner);
    }
    const current = partner ?? row;
    resolved.set(current, settle(current));
  }
  return { order, resolved, gaps, chains };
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

/**
 * The link of every debit card, and of every card named by its last four digits: from
 * config, else from the chain.
 */
export function linkCards(rows: Row[], known: Known): Map<string, CardLink> {
  const kinds = new Map(known.bareCards);
  for (const { ids } of rows) if (ids.debitCard) kinds.set(ids.debitCard, "debit_card");

  const links = new Map<string, CardLink>();
  for (const [id, kind] of kinds) {
    const accountId = known.configuredAccount(id, kind);
    if (accountId) links.set(id, { accountId, source: "config" });
  }

  const counts = new Map<string, Map<string, number>>();
  walk(rows, links, known, (cardId, accountId) => {
    const perAccount = counts.get(cardId) ?? new Map<string, number>();
    perAccount.set(accountId, (perAccount.get(accountId) ?? 0) + 1);
    counts.set(cardId, perAccount);
  });

  for (const id of kinds.keys()) if (!links.has(id)) links.set(id, winner(counts.get(id)));
  return links;
}
