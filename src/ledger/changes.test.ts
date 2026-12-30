// What a client that follows the cursor is told (SPEC 21.7). Every value is made up.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Transaction } from "../types.ts";
import { migrate, openLedger, replaceDerived, setMeta } from "./index.ts";
import { CursorGoneError, getTransaction, listChanges, QueryError } from "./queries.ts";
import { makeTransaction, type TempLedger, tempLedger, txId } from "./testing.ts";

const TZ = "Asia/Qatar";
let ledger: TempLedger;
beforeEach(() => {
  ledger = tempLedger();
});
afterEach(() => ledger.cleanup());

const store = (...transactions: Transaction[]) =>
  replaceDerived(ledger.db, { accounts: [], cards: [], transactions });
const changes = (since?: string, limit?: number) =>
  listChanges(ledger.db, { timezone: TZ, since, limit });
const ids = (page: { transactions: Transaction[] }) => page.transactions.map((t) => t.id);
const table = () => ledger.db.query("SELECT * FROM changes ORDER BY seq").all();

const a = makeTransaction("a");
const b = makeTransaction("b", { status: "declined" });
const c = makeTransaction("c");

describe("changes", () => {
  test("without a cursor are every row, declined ones too", () => {
    store(a, b);
    const page = changes();
    expect(page).toMatchObject({ transactions: [a, b], gone: [], more: false });
    expect(changes(page.cursor)).toEqual({ ...page, transactions: [] });
  });

  test("of an empty ledger give a cursor that works later", () => {
    const { cursor, ...rest } = changes();
    expect(rest).toEqual({ transactions: [], gone: [], more: false });
    store(a);
    expect(ids(changes(cursor))).toEqual([a.id]);
  });

  test("name what is new, different and gone, and nothing else", () => {
    store(a, b);
    const { cursor } = changes();
    const noted = { ...b, note: "made-up note" };
    store(noted, c);
    expect(changes(cursor)).toMatchObject({ transactions: [noted, c], gone: [a.id], more: false });
  });

  test("send an exclusion and its reversal as updates to the same transaction", () => {
    store(a, b);
    const { cursor } = changes();
    const excluded = { ...a, excluded: true };
    store(excluded, b);
    const page = changes(cursor);
    expect(page).toMatchObject({ transactions: [excluded], gone: [] });
    store(a, b);
    expect(changes(page.cursor)).toMatchObject({ transactions: [a], gone: [] });
  });

  test("leave gone ids out without a cursor", () => {
    store(a, b);
    store(b);
    const page = changes();
    expect(page).toMatchObject({ transactions: [b], gone: [], more: false });
    expect(changes(page.cursor).gone).toEqual([]);
  });

  test("tell a client that is part way through a first sync what went", () => {
    store(a, b, c);
    const first = changes(undefined, 1);
    expect(first).toMatchObject({ transactions: [a], more: true });
    store(b, c);
    expect(changes(first.cursor)).toMatchObject({ transactions: [b, c], gone: [a.id] });
  });

  test("give a row that came back as present", () => {
    store(a, b);
    const { cursor } = changes();
    store(b);
    store(a, b);
    expect(changes(cursor)).toMatchObject({ transactions: [a], gone: [] });
  });

  test("are not written when nothing differs but the order", () => {
    store(a, b, c);
    const before = table();
    store(a, b, c);
    store(c, a, b);
    expect(table()).toEqual(before);
  });

  test("keep one row for each transaction", () => {
    for (let amountMinor = 1; amountMinor <= 5; amountMinor++) store({ ...a, amountMinor }, b);
    expect(table()).toEqual([
      { seq: 2, transaction_id: b.id, gone: 0 },
      { seq: 6, transaction_id: a.id, gone: 0 },
    ]);
  });

  test("are not written by a rebuild that fails", () => {
    store(a);
    const before = table();
    expect(() => store(b, c, c)).toThrow();
    expect(table()).toEqual(before);
  });
});

describe("a cursor", () => {
  test("from another ledger is gone", () => {
    store(a);
    const { cursor } = changes();
    setMeta(ledger.db, "ledger_id", "made-anew");
    expect(() => changes(cursor)).toThrow(CursorGoneError);
  });

  test("from before an older copy was put back is gone", () => {
    store(a);
    const copy = `${ledger.path}.copy`;
    ledger.db.query("VACUUM INTO ?").run(copy);
    store(a, b);
    const { cursor } = changes();
    const restored = openLedger(copy);
    migrate(restored);
    const after = () => listChanges(restored, { timezone: TZ, since: cursor });
    expect(after).toThrow(CursorGoneError);
    // Also once the copy has as many changes as the client has seen.
    replaceDerived(restored, { accounts: [], cards: [], transactions: [a, c] });
    expect(after).toThrow(CursorGoneError);
    restored.close();
  });

  test("is gone when times are written in another time zone", () => {
    store(a);
    const { cursor } = changes();
    const elsewhere = { timezone: "Asia/Kolkata", since: cursor };
    expect(() => listChanges(ledger.db, elsewhere)).toThrow(CursorGoneError);
  });

  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  test.each([
    "",
    "nonsense",
    encode([1, "x"]),
    encode([1, "x", TZ, 1, "m", -1]),
    encode([1, "x", TZ, 1, "m", 1.5]),
    encode([2, "x", TZ, 1, "m", 1]),
  ])("%p cannot be read", (since) => {
    let error: unknown;
    try {
      changes(since);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(QueryError);
    expect(error).not.toBeInstanceOf(CursorGoneError);
  });

  test.each([0, 1001, 1.5])("does not take a limit of %p", (limit) => {
    expect(() => changes(undefined, limit)).toThrow(QueryError);
  });
});

/** Numbers from 0 up to `below`, the same ones for the same seed (mulberry32). */
function dice(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

test.each(Array.from({ length: 25 }, (_, seed) => seed))(
  "a client that follows the cursor ends with the ledger's rows (seed %i)",
  (seed) => {
    const roll = dice(seed);
    let rows = new Map<string, Transaction>();
    const rebuild = () => {
      const next = new Map(rows);
      for (let n = roll(6); n > 0; n--) {
        const guid = `m${roll(25)}`;
        const id = txId(guid);
        if (next.has(id) && roll(2) === 0) next.delete(id);
        else {
          const status = roll(4) === 0 ? "declined" : "posted";
          next.set(id, makeTransaction(guid, { status, amountMinor: roll(3) }));
        }
      }
      // Now and then in another order, which is no change.
      const list = [...next.values()];
      if (roll(3) === 0) list.reverse();
      store(...list);
      rows = next;
    };

    let client = new Map<string, Transaction>();
    let cursor: string | undefined;
    const pull = (): boolean => {
      const limit = 1 + roll(4);
      const page = changes(cursor, limit);
      expect(page.transactions.length + page.gone.length).toBeLessThanOrEqual(limit);
      if (cursor === undefined) expect(page.gone).toEqual([]);
      for (const t of page.transactions) client.set(t.id, t);
      for (const id of page.gone) client.delete(id);
      cursor = page.cursor;
      // Whenever it is told there is no more, it has everything.
      if (!page.more) expect(client).toEqual(rows);
      return page.more;
    };

    for (let n = 0; n < 12; n++) rebuild();
    for (let step = 0; step < 80; step++) {
      if (roll(3) === 0) rebuild();
      else pull();
      if (roll(40) === 0) {
        client = new Map();
        cursor = undefined;
      }
    }
    while (pull());
    expect(client).toEqual(rows);
    for (const t of client.values()) {
      expect(getTransaction(ledger.db, t.id, { includeText: false })).toEqual(t);
    }
  },
);
