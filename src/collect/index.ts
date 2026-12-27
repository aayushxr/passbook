// One collector run (SPEC section 9): reads new bank texts from Messages, matches them
// against the packs, stores them in the ledger and rebuilds the derived tables.

import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { loadConfig } from "../config.ts";
import { derive } from "../derive/index.ts";
import {
  finishRun,
  getMeta,
  listMatched,
  listMessages,
  migrate,
  openLedger,
  recordedPacks,
  recordPacks,
  replaceDerived,
  setMeta,
  startRun,
  upsertMessages,
} from "../ledger/index.ts";
import { type MessagesDb, openMessages, readByGuids, readMessages } from "../messages/index.ts";
import { type LoadedPacks, loadPacks, matchMessage } from "../packs/index.ts";
import type { Paths } from "../paths.ts";
import { sha256, shapeHash } from "../text.ts";
import { startOfDayUtc } from "../time.ts";
import type {
  Config,
  IncomingMessage,
  KnownPack,
  MatchResult,
  MessageRow,
  Pack,
  PackSummary,
  RunCounts,
  RunSummary,
  SkippedPack,
} from "../types.ts";
import { takeLock } from "./lock.ts";
import { describeProblem, errorName } from "./problem.ts";

export interface CollectOptions {
  paths: Paths;
  /** Parse every stored message again, as when a pack changes. */
  rebuild?: boolean;
  now?: () => Date;
}

/** The counts cover messages new to the ledger, not ones that were parsed again. */
export interface CollectResult extends RunSummary {
  /** True when another run was in progress. This one did nothing and has no `runs` row. */
  skipped: boolean;
  /** Stored messages that parsing again changed. */
  reparsed: number;
  /** Local packs this run could not use. Their stored messages were left as they were. */
  skippedPacks: SkippedPack[];
  /** When `ok` is false, one line that says what to do. It is safe to log. */
  problem: string | null;
}

/**
 * Does one run. A failure after the ledger is open is not thrown: it is recorded in the
 * `runs` row and returned with `ok` false. Only a ledger that cannot be opened or
 * migrated throws, because there is nowhere to record it.
 */
export async function collect(opts: CollectOptions): Promise<CollectResult> {
  const now = opts.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const outcome = { ...noCounts(), startedAt, skipped: false, reparsed: 0, skippedPacks: [] };

  const release = takeLock(join(opts.paths.dataDir, "collect.lock"));
  if (release === null) {
    const finishedAt = now().toISOString();
    return { ...outcome, ok: true, error: null, problem: null, finishedAt, skipped: true };
  }
  try {
    const db = openLedger(opts.paths.ledgerDb);
    try {
      migrate(db);
      const runId = startRun(db, startedAt);
      try {
        return await run(db, runId, startedAt, opts, now);
      } catch (error) {
        const failed: CollectResult = {
          ...outcome,
          ok: false,
          error: errorName(error),
          problem: describeProblem(error),
          finishedAt: now().toISOString(),
        };
        finishRun(db, runId, failed);
        return failed;
      }
    } finally {
      db.close();
    }
  } finally {
    release();
  }
}

async function run(
  db: Database,
  runId: number,
  startedAt: string,
  opts: CollectOptions,
  now: () => Date,
): Promise<CollectResult> {
  const config = loadConfig(opts.paths.configDir);
  const loaded = await loadPacks({ localDir: config.packsDir });
  const { packs } = loaded;
  const skippedPacks = loaded.skipped.map(({ dir, error }) => ({ dir, error }));
  const recorded = recordedPacks(db);
  const held = heldPackIds(loaded, recorded.known);
  const known = knownPacks(loaded, recorded.known, held);
  // In load order, because the first pack to match a message wins. The held ids count too:
  // when one is no longer held, its messages have to be parsed again.
  const packsHash = sha256(
    [...packs.map((pack) => `${pack.id} ${pack.hash}\n`), ...[...held].sort()].join(""),
  );
  const reparse = opts.rebuild === true || getMeta(db, "packs_hash") !== packsHash;
  // A new sender or an earlier `since` lets in messages the cursor has already passed.
  const rescan = reparse || getMeta(db, "config_hash") !== config.hash;
  const cursor = rescan ? 0 : Number(getMeta(db, "cursor_rowid") ?? 0);

  const messagesDb = openMessages(opts.paths.messagesDb);
  let incoming: IncomingMessage[];
  let stored: MessageRow[];
  let changed: MessageRow[];
  try {
    const senderKeys = [...new Set(packs.flatMap((pack) => pack.senders))];
    incoming = readMessages(messagesDb, { senderKeys, afterRowId: cursor });
    stored = reparse || incoming.length > 0 ? listMessages(db) : [];
    const mayChange = stored.filter((row) => !held.has(row.packId ?? ""));
    changed = reparse ? parseAgain(messagesDb, mayChange, packs) : [];
  } finally {
    messagesDb.close();
  }

  const storedGuids = new Set(stored.map((row) => row.guid));
  const isIncluded = sinceFilter(config);
  const added = incoming
    .filter((message) => !storedGuids.has(message.guid))
    .map((message) =>
      toRow(message, message.text, matchMessage(packs, message.sender, message.text)),
    )
    .filter(isIncluded);
  const lastRowId = incoming.reduce((last, message) => Math.max(last, message.rowId), cursor);

  // One transaction for the whole result. A reader, or a crash, sees the ledger as it was
  // before this run or as it is after it, and the cursor never passes a lost message.
  const result = db
    .transaction((): CollectResult => {
      upsertMessages(db, [...changed, ...added]);
      const messages = listMatched(db).filter(isIncluded);
      replaceDerived(db, derive({ messages, packs: known, config }));
      setMeta(db, "cursor_rowid", String(lastRowId));
      setMeta(db, "packs_hash", packsHash);
      setMeta(db, "config_hash", config.hash);
      recordPacks(db, { loaded: packs.map(summarisePack), skipped: skippedPacks, known });
      const summary: CollectResult = {
        ...countOutcomes(added),
        ok: true,
        error: null,
        problem: null,
        startedAt,
        finishedAt: now().toISOString(),
        skipped: false,
        reparsed: changed.length,
        skippedPacks,
      };
      finishRun(db, runId, summary);
      return summary;
    })
    .immediate();

  // A row that lost its text leaves the old copy in the write-ahead log until the log is
  // emptied. With a reader attached this does nothing, and a later checkpoint gets it.
  if (changed.length > 0) db.query("PRAGMA wal_checkpoint(TRUNCATE)").get();
  return result;
}

/**
 * The ids of the local packs that could not be used, whose stored messages stay as they
 * are. The ledger knows the id a directory had when it last loaded. The file may still give
 * one, and failing both, a pack's directory is usually named after it.
 */
function heldPackIds({ skipped, localDirs }: LoadedPacks, known: KnownPack[]): Set<string> {
  const held = new Set<string>();
  for (const { dir, id } of skipped) {
    const ids = known.filter((pack) => pack.dir === dir).map((pack) => pack.id);
    if (id !== null) ids.push(id);
    for (const each of ids.length > 0 ? ids : [dir]) if (!localDirs.has(each)) held.add(each);
  }
  return held;
}

/**
 * What the ledger knew about each pack, brought up to date by the ones that loaded. A pack
 * that is gone stays, since a stored message may still be from it. So do the labels of a
 * held one, whose place a built-in pack with the same id may have taken.
 */
function knownPacks(loaded: LoadedPacks, before: KnownPack[], held: Set<string>): KnownPack[] {
  const known = new Map(before.map((pack) => [pack.id, pack]));
  for (const { id, currency, labels } of loaded.packs) {
    const old = held.has(id) ? known.get(id) : undefined;
    const dir = loaded.localDirs.get(id) ?? null;
    const added = labels.filter(({ prefix }) => !old?.labels.some((l) => l.prefix === prefix));
    known.set(
      id,
      old ? { ...old, labels: [...old.labels, ...added] } : { id, currency, labels, dir },
    );
  }
  return [...known.values()];
}

/**
 * Matches the stored messages again and returns the rows that came out different. A
 * matched row is parsed from its stored text, so it survives being deleted from Messages.
 * Any other row kept no text, so it is read from Messages, and stays as it is when gone.
 *
 * A matched row that no template fits any more loses its text only while Messages still
 * has it. Without that copy the transaction could never be read again.
 */
function parseAgain(messagesDb: MessagesDb, stored: MessageRow[], packs: Pack[]): MessageRow[] {
  const readable = (rows: MessageRow[]): Map<string, IncomingMessage> => {
    const found = readByGuids(
      messagesDb,
      rows.map((row) => row.guid),
    );
    return new Map(found.map((message) => [message.guid, message]));
  };
  const found = readable(stored.filter((row) => row.rawText === null));
  const changed = stored.flatMap((row) => {
    const text = row.rawText ?? found.get(row.guid)?.text;
    if (text === undefined) return [];
    const next = toRow(row, text, matchMessage(packs, row.sender, text));
    return Bun.deepEquals(next, row) ? [] : [{ row, next }];
  });
  const isLosing = ({ row, next }: (typeof changed)[number]) =>
    row.outcome === "matched" && next.outcome === "unmatched";
  const losing = readable(changed.filter(isLosing).map(({ row }) => row));
  return changed
    .filter((change) => !isLosing(change) || losing.get(change.row.guid)?.text)
    .map(({ next }) => next);
}

function toRow(
  message: Pick<IncomingMessage, "guid" | "rowId" | "sender"> & { receivedAt: Date | string },
  text: string | null,
  result: MatchResult,
): MessageRow {
  const matched = result.outcome === "matched";
  return {
    guid: message.guid,
    rowId: message.rowId,
    sender: message.sender,
    receivedAt: new Date(message.receivedAt).toISOString(),
    packId: result.packId,
    outcome: result.outcome,
    templateId: "templateId" in result ? result.templateId : null,
    shapeHash: text === null ? null : shapeHash(text),
    rawText: matched ? text : null,
    parsed: matched ? result.event : null,
  };
}

/** Whether a message arrived on or after its bank's `since`, a date in the config's zone. */
function sinceFilter(config: Config): (row: Pick<MessageRow, "packId" | "receivedAt">) => boolean {
  const starts = new Map<string, number>();
  for (const [bank, { since }] of Object.entries(config.banks)) {
    if (since !== undefined) starts.set(bank, Date.parse(startOfDayUtc(since, config.timezone)));
  }
  return ({ packId, receivedAt }) =>
    Date.parse(receivedAt) >= (starts.get(packId ?? "") ?? Number.NEGATIVE_INFINITY);
}

function summarisePack(pack: Pack): PackSummary {
  return { id: pack.id, name: pack.name, templates: pack.templates.length };
}

function noCounts(): RunCounts {
  return { seen: 0, matched: 0, ignored: 0, unmatched: 0, rejected: 0 };
}

function countOutcomes(rows: MessageRow[]): RunCounts {
  const counts = noCounts();
  for (const row of rows) {
    counts.seen += 1;
    counts[row.outcome] += 1;
  }
  return counts;
}
