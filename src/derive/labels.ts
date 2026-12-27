// Reads the account and card an event names, against the labels its pack declares.

import type { LabelKind, PackFacts, ParsedEvent } from "../types.ts";

/** What one event names. At most one value per slot. */
export interface EventLabels {
  deposit: string | null;
  creditCard: string | null;
  debitCard: string | null;
  /** Card digits that are not one of the pack's labels, such as the last four. */
  bareCard: string | null;
}

type Slot = keyof EventLabels;

const SLOT: Record<LabelKind, Slot> = {
  deposit: "deposit",
  credit_card: "creditCard",
  debit_card: "debitCard",
};

/**
 * A label is one of the pack's prefixes followed by digits (SPEC 6.1). The prefix is
 * compared without regard to case and returned in the pack's spelling, so one account
 * never gets two ids.
 */
export function classify(
  value: string,
  pack: PackFacts | undefined,
): { label: string; kind: LabelKind } | null {
  let best: { label: string; kind: LabelKind; length: number } | null = null;
  for (const { prefix, kind } of pack?.labels ?? []) {
    const digits = value.slice(prefix.length);
    const matches =
      value.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase() && /^\d+$/.test(digits);
    if (matches && (best === null || prefix.length > best.length)) {
      best = { label: prefix + digits, kind, length: prefix.length };
    }
  }
  return best;
}

/**
 * The pack's label kind decides the slot, whichever field carried the label. A value
 * the pack does not list is a deposit account when it came in `account`, which is what
 * that field means, and a bare card when it came in `card`.
 */
export function readLabels(event: ParsedEvent, pack: PackFacts | undefined): EventLabels {
  const labels: EventLabels = { deposit: null, creditCard: null, debitCard: null, bareCard: null };
  const put = (value: string | undefined, fallback: Slot) => {
    if (value === undefined || value === "") return;
    const known = classify(value, pack);
    const slot = known ? SLOT[known.kind] : fallback;
    labels[slot] ??= known ? known.label : value;
  };
  put(event.account, "deposit");
  put(event.card, "bareCard");
  return labels;
}
