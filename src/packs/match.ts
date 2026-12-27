// Decides what one message is (SPEC 6.2, matching rules).

import { normalise, senderKey } from "../text.ts";
import type {
  Direction,
  EventKind,
  MatchResult,
  Pack,
  ParsedEvent,
  TemplateFields,
} from "../types.ts";
import { type CompiledTemplate, compiledTemplates, runTemplate } from "./template.ts";

const DEFAULT_DIRECTION: Record<EventKind, Direction> = {
  purchase: "debit",
  cash_withdrawal: "debit",
  transfer_out: "debit",
  debit: "debit",
  fee: "debit",
  transfer_in: "credit",
  salary: "credit",
  credit: "credit",
  refund: "credit",
  card_payment: "credit",
};

/** Bank alerts carry no links, so a message with one is not from the bank (SPEC 6.2). */
const LINK = /https?:\/\//i;

function toEvent(
  kind: EventKind,
  template: CompiledTemplate,
  fields: TemplateFields,
  pack: Pack,
): ParsedEvent {
  const text = (field: string) => {
    const value = fields[field];
    return typeof value === "string" ? value : undefined;
  };
  return {
    kind,
    direction: template.direction ?? DEFAULT_DIRECTION[kind],
    status: fields.pending === true ? "pending" : template.status,
    amountMinor: typeof fields.amount === "number" ? fields.amount : null,
    currency: text("currency") ?? pack.currency,
    ...(typeof fields.amount === "number" &&
      fields.currency === undefined && { currencyAssumed: true }),
    approximate: fields.approximate === true,
    ...withoutUndefined({
      account: text("account"),
      card: text("card"),
      cardKind: template.cardKind,
      merchant: text("merchant"),
      counterparty: text("counterparty"),
      balanceMinor: typeof fields.balance === "number" ? fields.balance : undefined,
      balanceCurrency: text("balance_currency"),
      valueDate: text("value_date"),
      occurredAt: text("occurred_at"),
      reference: text("reference"),
    }),
  };
}

/** Drops the keys a message gave no value for, so the stored event has no empty fields. */
function withoutUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;
}

/** The ids of every template of the pack that matches the text, in file order. */
export function matchingTemplates(pack: Pack, text: string): string[] {
  const normalised = normalise(text);
  return compiledTemplates(pack)
    .filter((template) => runTemplate(template, normalised, pack.currency) !== null)
    .map((template) => template.id);
}

/**
 * Runs a message through the packs that claim its sender. Templates are tried in file
 * order and the first match wins. A sender no pack claims is unmatched with no pack.
 */
export function matchMessage(packs: Pack[], sender: string, text: string | null): MatchResult {
  const key = senderKey(sender);
  const claimed = packs.filter((pack) => pack.senders.includes(key));
  const packId = claimed[0]?.id ?? null;
  if (text === null) return { outcome: "unmatched", packId };
  if (LINK.test(text)) return { outcome: "rejected", packId, reason: "link" };

  const normalised = normalise(text);
  for (const pack of claimed) {
    for (const template of compiledTemplates(pack)) {
      const fields = runTemplate(template, normalised, pack.currency);
      if (!fields) continue;
      if (template.kind === "ignore") {
        return { outcome: "ignored", packId: pack.id, templateId: template.id };
      }
      return {
        outcome: "matched",
        packId: pack.id,
        templateId: template.id,
        fields,
        event: toEvent(template.kind, template, fields, pack),
      };
    }
  }
  return { outcome: "unmatched", packId };
}
