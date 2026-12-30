// Types shared across modules. This file is the contract between them (SPEC section 5).
// Change it only when a ticket needs to, and say so in the pull request.

export type Outcome = "matched" | "ignored" | "unmatched" | "rejected";

export type LabelKind = "deposit" | "debit_card" | "credit_card";

export type CardKind = Exclude<LabelKind, "deposit">;

export type Direction = "debit" | "credit";

/** What a template can produce. `ignore` recognises a message that is not a transaction. */
export type TemplateKind =
  | "purchase"
  | "cash_withdrawal"
  | "transfer_out"
  | "transfer_in"
  | "salary"
  | "debit"
  | "credit"
  | "refund"
  | "fee"
  | "card_payment"
  | "ignore";

export type EventKind = Exclude<TemplateKind, "ignore">;

/** `gap` exists only on derived rows (SPEC 10.2). */
export type TransactionKind = EventKind | "gap";

export type EventStatus = "posted" | "pending" | "declined";

/**
 * `inferred` exists only on gap rows, and on the ones known to be a card payment. `not_on_statement` is a text the bank's own statement
 * should have shown and did not (SPEC 18.4).
 */
export type TransactionStatus = EventStatus | "inferred" | "not_on_statement";

/**
 * What a transaction is known from. A gap row is worked out from texts. `manual` is a gap the
 * user named (SPEC 20).
 */
export type TransactionSource = "text" | "statement" | "both" | "manual";

// ---------------------------------------------------------------- Messages

export interface IncomingMessage {
  rowId: number;
  guid: string;
  /** Sender exactly as Messages stores it. Compare with `senderKey()`. */
  sender: string;
  /** Null when Messages holds no readable body. */
  text: string | null;
  receivedAt: Date;
}

// ---------------------------------------------------------------- Packs

export interface PackLabel {
  prefix: string;
  kind: LabelKind;
}

export interface PackTemplate {
  id: string;
  kind: TemplateKind;
  status: EventStatus;
  /** Present only when the pack overrides the default for the kind. */
  direction?: Direction;
  /** Exactly one of `text` and `regex` is set. */
  text?: string;
  regex?: string;
  /** For `regex` templates: field name to placeholder type, where the default is wrong. */
  types?: Record<string, string>;
  /** What the text says a card named by its last four digits is, when it says. */
  cardKind?: CardKind;
  /** Constant fields added to every match. */
  set?: TemplateFields;
}

/** A fee the bank sends a text of its own about, apart from the transfer it was for. */
export interface PackFee {
  /** The template of the transfer. */
  transfer: string;
  /** The template of the fee's text, which does not say what it was for. */
  fee: string;
  /** The largest amount, in the pack's currency, that is taken for the fee. */
  upToMinor: number;
  currency: string;
}

export interface Pack {
  id: string;
  name: string;
  country: string;
  /** Default ISO 4217 code for amounts that print no currency. */
  currency: string;
  /** IANA zone the bank prints dates in. */
  timezone: string;
  /** Sender keys, already passed through `senderKey()`. */
  senders: string[];
  labels: PackLabel[];
  templates: PackTemplate[];
  /** Absent when the pack names none. */
  fees?: PackFee[];
  /** How to read the bank's statements. Absent when the pack describes none. */
  statements?: StatementLayout[];
  /** SHA-256 of the pack file's text. Changes when the pack changes. */
  hash: string;
}

/** The columns of a statement's table, by what the bank prints above each. */
export interface StatementColumns {
  date: string;
  description: string;
  debit: string;
  credit: string;
  balance: string;
}

/** The table that sums up the statement, by what the bank prints above each value. */
export interface StatementSummary {
  account: string;
  currency: string;
  debit: string;
  credit: string;
  opening: string;
  closing: string;
}

/** One type of statement line, by the code the bank prints on its first row. */
export interface StatementLineType {
  type: string;
  kind: EventKind;
  /** Tried in order on the rows below the first, joined by newlines. The first match wins. */
  details: RegExp[];
}

/** Where one bank's statement keeps things (SPEC 18.2). */
export interface StatementLayout {
  id: string;
  accountKind: AccountKind;
  /** Format of the date column, as in `{field:date(FORMAT)}`. */
  date: string;
  columns: StatementColumns;
  summary: StatementSummary;
  /** Descriptions of the rows that carry the first and the last balance. */
  opening: string;
  closing: string;
  /** The bank's name for a currency, to its ISO 4217 code. */
  currencies: Record<string, string>;
  lines: StatementLineType[];
}

/** One loaded pack as the ledger records it and `get_status` reports it. */
export interface PackSummary {
  id: string;
  name: string;
  /** How many templates the pack holds. */
  templates: number;
}

/** A local pack that could not be used, as the ledger records it and `get_status` reports it. */
export interface SkippedPack {
  /** Its directory under the packs directory, which is all that is certain about it. */
  dir: string;
  /** One line that names the pack and what is wrong with it. */
  error: string;
}

/**
 * The named values a template captured, in the vocabulary of SPEC 6.3.
 * Money is in minor units. This is what a fixture's `expect.fields` is compared with.
 */
export type TemplateFields = Record<string, string | number | boolean>;

/** A transaction as one message describes it, before accounts are resolved. */
export interface ParsedEvent {
  kind: EventKind;
  direction: Direction;
  status: EventStatus;
  /** Null when the bank printed no amount, which happens on some declines. */
  amountMinor: number | null;
  currency: string;
  /** Present when the bank printed an amount and no currency, so `currency` is the pack's. */
  currencyAssumed?: true;
  approximate: boolean;
  /** Deposit account label. */
  account?: string;
  /** Card label, or the last four digits when the bank prints those. */
  card?: string;
  /** What the text says the card is. Absent when it does not say, or prints a label. */
  cardKind?: CardKind;
  merchant?: string;
  counterparty?: string;
  /** In the decimal places of `balanceCurrency`, or of the pack's currency without one. */
  balanceMinor?: number;
  /** Absent when the bank printed the balance without a currency. */
  balanceCurrency?: string;
  /** ISO date, `YYYY-MM-DD`. */
  valueDate?: string;
  /** UTC ISO time the bank printed, when it printed one. */
  occurredAt?: string;
  reference?: string;
}

export type MatchResult =
  | {
      outcome: "matched";
      packId: string;
      templateId: string;
      fields: TemplateFields;
      event: ParsedEvent;
    }
  | { outcome: "ignored"; packId: string; templateId: string }
  | { outcome: "unmatched"; packId: string | null }
  | { outcome: "rejected"; packId: string | null; reason: "link" };

// ---------------------------------------------------------------- Config

export interface Config {
  timezone: string;
  /** Absolute path of the local packs directory. */
  packsDir: string;
  /** Whether the MCP server gives out the text of a matched message. */
  includeMessageText: boolean;
  /** Whether an assistant on this Mac may change what the user says, over stdio (SPEC 21.5). */
  allowChanges: boolean;
  /** The port `passbook serve` listens on. The one after it is for tunnels. */
  serverPort: number;
  /** Keyed by pack id. */
  banks: Record<string, { since?: string; defaultAccount?: string }>;
  /** Keyed by account id, `<pack id>:<label>`. */
  accounts: Record<
    string,
    {
      nickname?: string;
      /** ISO 4217 code of the account's balance. */
      currency?: string;
      /** Major units as decimal text. Only the derivation knows the account's currency. */
      creditLimit?: string;
      /** The credit card account whose limit this one draws on. */
      sharesLimitWith?: string;
    }
  >;
  /** Keyed by card id. `account` is an account id. */
  cards: Record<string, { account?: string }>;
  /** SHA-256 of the config file's text, or of the empty string when there is no file. */
  hash: string;
}

// ---------------------------------------------------------------- Derived rows

export type AccountKind = "deposit" | "credit_card";

export interface Account {
  /** `<pack id>:<label>` */
  id: string;
  bank: string;
  label: string;
  kind: AccountKind;
  currency: string;
  nickname: string | null;
  creditLimitMinor: number | null;
  /**
   * Set on credit card accounts that draw on one limit: the id of the account the limit is
   * configured on, which is the same for all of them. Null when the limit is its own.
   */
  limitId: string | null;
  /** Latest known balance. Available credit for a credit card, from any card on its limit. */
  balanceMinor: number | null;
  balanceAt: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export type CardLinkSource = "config" | "chain" | "self" | "none";

export interface Card {
  /** `<pack id>:<label>` */
  id: string;
  bank: string;
  label: string;
  /** Null for a card named by its last four digits when no text says what it is. */
  kind: CardKind | null;
  /** The account the card draws on. A labelled credit card points at its own account. */
  accountId: string | null;
  linkSource: CardLinkSource;
}

/** `statement`: the row exists only because a statement of that account has it. */
export type AccountResolution =
  "label" | "card_link" | "chain" | "default" | "sole" | "statement" | "none";

export interface Transaction {
  id: string;
  /** Null on gap rows, and on rows only a statement has. */
  messageGuid: string | null;
  bank: string;
  accountId: string | null;
  cardId: string | null;
  kind: TransactionKind;
  direction: Direction;
  status: TransactionStatus;
  amountMinor: number | null;
  currency: string;
  approximate: boolean;
  merchant: string | null;
  counterparty: string | null;
  balanceMinor: number | null;
  /** The currency of `balanceMinor`, which is not always the amount's. Null without one. */
  balanceCurrency: string | null;
  /** The bank's reference for the transaction. */
  reference: string | null;
  /**
   * UTC ISO. The bank's printed time when it gave one, else the time the text arrived. A row
   * only a statement has, and with no time on it, is at the start of the day it was posted.
   */
  occurredAt: string;
  valueDate: string | null;
  templateId: string | null;
  accountResolution: AccountResolution;
  internal: boolean;
  /** Gap rows only: the time of the event before the gap. */
  windowStart: string | null;
  source: TransactionSource;
  /** `YYYY-MM-DD`, the day the statement gives. Null when no statement has the row. */
  postedOn: string | null;
  /** What the text said, when the statement settled another amount or currency. */
  textAmountMinor: number | null;
  textCurrency: string | null;
  /** The amount in the currency of the purchase, when a statement prints one. */
  foreignAmountMinor: number | null;
  foreignCurrency: string | null;
  /** The shop or person as the statement names it. */
  statementName: string | null;
  /** A text and a statement line may be the same, and nobody has said (SPEC 18.3). */
  possibleDuplicate: boolean;
  /**
   * The part of `amountMinor` that came from gaps the user added to this purchase (SPEC 20).
   * Below zero when money came back. Null without one.
   */
  addedMinor: number | null;
  /** On a transfer whose fee has a row of its own: that row, and its amount. */
  feeId: string | null;
  feeMinor: number | null;
  /** On such a fee: the transfer it was for. */
  feeOf: string | null;
  /** Null without one, and until section 21 of the SPEC has been applied. */
  categoryId: string | null;
  /** What decided the category. Null when nothing did. */
  categorySource: CategorySource | null;
  /** The shop as the shared list names it, the same for every branch. Null when it is not there. */
  shop: string | null;
  /** What the user wrote about it. */
  note: string | null;
  /** Left out of spending and cash flow at the user's request. */
  excluded: boolean;
}

/** `list` is the shared list of shops, and `kind` the kind of the transaction (SPEC 21.2). */
export type CategorySource = "user" | "rule" | "list" | "kind";

/** What the user said a gap was. It holds while the gap has this amount. */
export interface GapNote {
  gapId: string;
  amountMinor: number;
  is:
    | {
        kind: EventKind;
        /** The shop or the person. */
        name: string | null;
        /** `YYYY-MM-DD`. Null leaves the row at the end of the gap's window. */
        happenedOn: string | null;
      }
    | { purchaseId: string };
}

/** One line of a statement, reduced to what the ledger keeps of it (SPEC 18.1). */
export interface StatementLine {
  /** `YYYY-MM-DD`. */
  postedOn: string;
  /** UTC ISO time of the purchase, when the bank printed one. */
  occurredAt: string | null;
  /** `YYYY-MM-DD` of the purchase, when the bank printed one. */
  purchasedOn: string | null;
  /** Negative for a debit. In the statement's currency. */
  amountMinor: number;
  balanceMinor: number;
  kind: EventKind;
  /** The shop or the person. */
  name: string | null;
  reference: string | null;
  foreignAmountMinor: number | null;
  foreignCurrency: string | null;
}

/** A statement as read from its file. */
export interface ParsedStatement {
  currency: string;
  openingMinor: number;
  closingMinor: number;
  /** `YYYY-MM-DD` of the first and the last line. */
  startsOn: string;
  endsOn: string;
  lines: StatementLine[];
}

/** A statement in the ledger. */
export interface Statement extends ParsedStatement {
  id: string;
  bank: string;
  accountId: string;
  /** Fingerprint of the account number, and its last four digits. The number is not kept. */
  numberHash: string;
  last4: string;
  fileName: string;
  fileHash: string;
  /** UTC ISO. */
  importedAt: string;
  /**
   * What the user said about unclear lines: position in `lines` to the id of the
   * transaction it is, or null for none of them.
   */
  picks: Map<number, string | null>;
}

/** One matched message, as the derivation reads it from the ledger. */
export interface MatchedMessage {
  guid: string;
  rowId: number;
  packId: string;
  templateId: string;
  /** UTC ISO. */
  receivedAt: string;
  event: ParsedEvent;
}

/** What the derivation needs to know about a pack. */
export type PackFacts = Pick<Pack, "id" | "currency" | "labels" | "fees">;

/** `PackFacts` kept in the ledger, for messages whose pack does not load or is gone. */
export interface KnownPack extends PackFacts {
  /** The local pack's directory. Null for a built-in pack. */
  dir: string | null;
}

export interface DeriveInput {
  messages: MatchedMessage[];
  /** The packs of every message, whether or not they could be loaded this time. */
  packs: PackFacts[];
  config: Config;
  /** Gaps the user explained, which are not paired with anything. */
  explained?: ExplainedGaps;
}

/** Amount in minor units by gap id. */
export type ExplainedGaps = ReadonlyMap<string, number>;

export interface DeriveOutput {
  accounts: Account[];
  cards: Card[];
  /**
   * In the order the balance chain walked them, with each gap row before the event that
   * revealed it. The ledger keeps this order to break ties between equal times.
   */
  transactions: Transaction[];
}

// ---------------------------------------------------------------- Ledger rows

/** One row of the `messages` table, the ingest log (SPEC 8.1). */
export interface MessageRow {
  guid: string;
  rowId: number;
  sender: string;
  /** UTC ISO. */
  receivedAt: string;
  /** Null when no pack claims the sender, which the collector never inserts today. */
  packId: string | null;
  outcome: Outcome;
  templateId: string | null;
  /** Null when the message had no readable text. */
  shapeHash: string | null;
  /** Set only when `outcome` is `matched`. */
  rawText: string | null;
  /** Set only when `outcome` is `matched`. */
  parsed: ParsedEvent | null;
}

// ---------------------------------------------------------------- Runs

export interface RunCounts {
  seen: number;
  matched: number;
  ignored: number;
  unmatched: number;
  rejected: number;
}

export interface RunSummary extends RunCounts {
  ok: boolean;
  /** Error name when `ok` is false, for example `MessagesPermissionError`. */
  error: string | null;
  startedAt: string;
  finishedAt: string;
}
