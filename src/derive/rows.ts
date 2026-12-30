// One row per matched message, in the order the derivation walks them.

import { sha256 } from "../text.ts";
import type { DeriveInput, ParsedEvent, Transaction } from "../types.ts";
import { type EventLabels, readLabels } from "./labels.ts";

export interface Row {
  /** Filled in as the derivation goes. `accountId` starts null. */
  tx: Transaction;
  event: ParsedEvent;
  /** Labels as the pack spells them. */
  labels: EventLabels;
  /** The same labels as ids. A credit card's id is also its account's id. */
  ids: EventLabels;
  /** Arrival time. Ordering and the reorder window use this, never the printed time. */
  receivedMs: number;
  rowId: number;
  /** The currency money without one was read in. Null when the pack is not known. */
  packCurrency: string | null;
}

function hash16(text: string): string {
  return sha256(text).slice(0, 16);
}

export function transactionId(guid: string): string {
  return `tx_${hash16(guid)}`;
}

export function gapId(accountId: string, beforeId: string, afterId: string): string {
  return `gap_${hash16(`${accountId}|${beforeId}|${afterId}`)}`;
}

/** Splits `<pack id>:<label>`. An id without a colon keeps `fallbackBank`. */
export function splitId(id: string, fallbackBank: string): { bank: string; label: string } {
  const colon = id.indexOf(":");
  if (colon < 0) return { bank: fallbackBank, label: id };
  return { bank: id.slice(0, colon), label: id.slice(colon + 1) };
}

/** Rows ordered by arrival time, then `rowId` (SPEC 10). */
export function readRows({ messages, packs }: DeriveInput): Row[] {
  const packById = new Map(packs.map((pack) => [pack.id, pack]));
  const rows = messages.map((message): Row => {
    const { event, packId } = message;
    const pack = packById.get(packId);
    const labels = readLabels(event, pack);
    const id = (label: string | null) => (label === null ? null : `${packId}:${label}`);
    const ids: EventLabels = {
      deposit: id(labels.deposit),
      creditCard: id(labels.creditCard),
      debitCard: id(labels.debitCard),
      bareCard: id(labels.bareCard),
    };
    return {
      event,
      labels,
      ids,
      receivedMs: Date.parse(message.receivedAt),
      rowId: message.rowId,
      packCurrency: pack?.currency ?? null,
      tx: {
        id: transactionId(message.guid),
        messageGuid: message.guid,
        bank: packId,
        accountId: null,
        cardId: ids.creditCard ?? ids.debitCard ?? ids.bareCard,
        kind: event.kind,
        direction: event.direction,
        status: event.status,
        amountMinor: event.amountMinor,
        currency: event.currency,
        approximate: event.approximate,
        merchant: event.merchant ?? null,
        counterparty: event.counterparty ?? null,
        // Filled in once the account, and so its currency, is known.
        balanceMinor: null,
        balanceCurrency: null,
        reference: event.reference ?? null,
        occurredAt: event.occurredAt ?? message.receivedAt,
        valueDate: event.valueDate ?? null,
        templateId: message.templateId,
        accountResolution: "none",
        internal: false,
        windowStart: null,
        source: "text",
        postedOn: null,
        textAmountMinor: null,
        textCurrency: null,
        foreignAmountMinor: null,
        foreignCurrency: null,
        statementName: null,
        possibleDuplicate: false,
        addedMinor: null,
        feeId: null,
        feeMinor: null,
        feeOf: null,
        categoryId: null,
        categorySource: null,
        shop: null,
        note: null,
        excluded: false,
      },
    };
  });
  return rows.sort((a, b) => a.receivedMs - b.receivedMs || a.rowId - b.rowId);
}
