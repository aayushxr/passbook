// Builders for the hand-made event lists the derivation tests use. Every bank, label,
// amount and name here is invented.

import type {
  Config,
  DeriveOutput,
  EventKind,
  MatchedMessage,
  Pack,
  ParsedEvent,
  Transaction,
} from "../types.ts";
import { derive } from "./index.ts";

function pack(id: string): Pack {
  return {
    id,
    name: `${id} bank`,
    country: "QA",
    currency: "QAR",
    timezone: "Asia/Qatar",
    senders: [id],
    labels: [
      { prefix: "SAV", kind: "deposit" },
      { prefix: "CUR", kind: "deposit" },
      { prefix: "DC", kind: "debit_card" },
      { prefix: "CC", kind: "credit_card" },
    ],
    templates: [],
    hash: `${id}-hash`,
  };
}

export const PACKS: Pack[] = [pack("alpha"), pack("beta")];

const DEBIT_KINDS = new Set<EventKind>([
  "purchase",
  "cash_withdrawal",
  "transfer_out",
  "debit",
  "fee",
]);

/** `"10:05"` or `"10:05:30"` on the test day, or `"2 10:05"` for a later day, as UTC ISO. */
export function at(time: string): string {
  const [first, second] = time.split(" ");
  const day = second === undefined ? 1 : Number(first);
  const clock = second ?? first ?? "";
  const padded = clock.length === 5 ? `${clock}:00` : clock;
  return `2026-03-${String(day).padStart(2, "0")}T${padded}.000Z`;
}

/** One message. `at` is when it arrived. Everything else is the parsed event. */
export interface Entry extends Partial<ParsedEvent> {
  at: string;
  kind: EventKind;
  guid?: string;
  rowId?: number;
  pack?: string;
  /** The time the bank printed, in the same short form as `at`. */
  printed?: string;
}

/** Messages with guids `m1`, `m2`, ... and row ids in the order given. */
export function history(...entries: Entry[]): MatchedMessage[] {
  return entries.map((entry, i) => {
    const { at: arrived, guid, rowId, pack: packId, printed, ...fields } = entry;
    const event: ParsedEvent = {
      direction: DEBIT_KINDS.has(entry.kind) ? "debit" : "credit",
      status: "posted",
      amountMinor: null,
      currency: "QAR",
      approximate: false,
      ...fields,
    };
    if (printed !== undefined) event.occurredAt = at(printed);
    return {
      guid: guid ?? `m${i + 1}`,
      rowId: rowId ?? i + 1,
      packId: packId ?? "alpha",
      templateId: `${entry.kind}-template`,
      receivedAt: at(arrived),
      event,
    };
  });
}

export function config(partial: Partial<Config> = {}): Config {
  return {
    timezone: "Asia/Qatar",
    packsDir: "/nowhere/packs",
    includeMessageText: true,
    allowChanges: false,
    serverPort: 7277,
    banks: {},
    accounts: {},
    cards: {},
    hash: "config-hash",
    ...partial,
  };
}

export function run(entries: Entry[], settings: Partial<Config> = {}): DeriveOutput {
  return derive({ messages: history(...entries), packs: PACKS, config: config(settings) });
}

/** The transaction made from the message with this guid. */
export function txOf(output: DeriveOutput, guid: string): Transaction {
  const found = output.transactions.find((tx) => tx.messageGuid === guid);
  if (found === undefined) throw new Error(`no transaction for ${guid}`);
  return found;
}

export function gapsOf(output: DeriveOutput): Transaction[] {
  return output.transactions.filter((tx) => tx.kind === "gap");
}

/** Gap rows, and the ones that were found to be a card payment. */
export function inferredOf(output: DeriveOutput): Transaction[] {
  return output.transactions.filter((tx) => tx.status === "inferred");
}
