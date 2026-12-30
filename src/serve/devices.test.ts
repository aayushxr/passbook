// Devices, their tokens and pairing, against a ledger in a temporary directory (SPEC 21.6).

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import type { TestHome } from "../../test/helpers/home.ts";
import { createMessagesDb } from "../../test/helpers/messages-db.ts";
import { collect } from "../collect/index.ts";
import { run as deviceCommand } from "../commands/device.ts";
import { migrate, openLedger } from "../ledger/index.ts";
import type { Paths } from "../paths.ts";
import { type FakeSystem, fakeSystem, setupHome } from "../setup/testing.ts";
import { checkCaller, type Policy } from "./access.ts";
import { addDevice, allDevices, removeDevice, setMayChange, startPairing } from "./devices.ts";
import { createHandler } from "./index.ts";
import { type Exposure, writeExposure } from "./state.ts";

const FIRST = "pb_made-up-first-token";
const FUNNEL: Exposure = {
  mode: "funnel",
  host: "mac.example.ts.net",
  httpsPort: 443,
  targetPort: 7278,
};
const TAILSCALE: Exposure = { ...FUNNEL, mode: "tailscale", login: "owner@example.com" };
const ACCOUNTS = "/api/v1/accounts";
const PAIR = "/api/v1/pair";

let home: TestHome;
let paths: Paths;
let system: FakeSystem;
let keychain: string | null;
let logged: string[];

beforeEach(() => {
  ({ home, paths } = setupHome());
  const db = openLedger(paths.ledgerDb);
  migrate(db);
  db.close();
  writeExposure(paths.exposeFile, FUNNEL);
  keychain = null;
  logged = [];
  system = fakeSystem({
    async run([, verb]) {
      const found = keychain;
      if (verb === "delete-generic-password") keychain = null;
      return found === null
        ? { code: 44, problem: "not found", stdout: "" }
        : { code: 0, problem: "", stdout: found };
    },
    getJson: async () => ({ name: "passbook", exposed: "funnel" }),
  });
});
afterEach(() => home.cleanup());

const setup = () => ({ paths, binary: "/opt/passbook", system });
const remote = (exposure: Exposure = FUNNEL, token: string | null = null): Policy => ({
  kind: "remote",
  exposure,
  token,
});
const LOCAL: Policy = { kind: "local", port: 7277 };

function request(path: string, headers: Record<string, string> = {}, init: RequestInit = {}) {
  return new Request(`http://ignored${path}`, {
    ...init,
    headers: { host: "mac.example.ts.net", ...headers },
  });
}
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const send = (what: Request, policy: Policy = remote()) =>
  createHandler(policy, { paths, exposure: FUNNEL, log: (line) => logged.push(line) })(what);
const pair = (body: string | ReadableStream, policy?: Policy, headers?: Record<string, string>) =>
  send(request(PAIR, headers, { method: "POST", body }), policy);
const withCode = (code: string) => JSON.stringify({ code });

const phone = { name: "Sample phone", mayChange: true };
async function newCode(now = new Date()): Promise<string> {
  const { address } = await startPairing(phone, paths, now);
  return new URL(address).searchParams.get("code") ?? "";
}
function rows<T>(sql: string): T[] {
  const db = openLedger(paths.ledgerDb, { readonly: true });
  try {
    return db.query<T, []>(sql).all();
  } finally {
    db.close();
  }
}
/** Holds the ledger as a collector run does while it writes. */
function holdLedger(): () => void {
  const db = new Database(paths.ledgerDb);
  db.run("BEGIN IMMEDIATE");
  return () => {
    db.run("ROLLBACK");
    db.close();
  };
}

describe("tokens", () => {
  test("only a device that was allowed to may change anything", async () => {
    const reader = await addDevice({ name: "Reader", mayChange: false }, paths, new Date());
    const writer = await addDevice(phone, paths, new Date());
    const ask = (policy: Policy, headers: Record<string, string>) =>
      checkCaller(request(ACCOUNTS, headers), policy, paths.ledgerDb);
    for (const exposure of [FUNNEL, TAILSCALE]) {
      const policy = remote(exposure, FIRST);
      expect(ask(policy, bearer(reader.token))).toEqual({ mayChange: false });
      expect(ask(policy, bearer(writer.token))).toEqual({ mayChange: true });
      expect(ask(policy, bearer(FIRST))).toEqual({ mayChange: false });
      for (const wrong of [bearer(`${writer.token}x`), { authorization: "Basic eDp5" }]) {
        expect(ask(policy, wrong)).toMatchObject({ status: 401 });
      }
    }
    expect(ask(remote(TAILSCALE), {})).toEqual({ mayChange: false });
    expect(ask(remote(FUNNEL), {})).toMatchObject({ status: 401 });
    expect(ask(LOCAL, bearer(writer.token))).toEqual({ mayChange: false });
  });

  test("a token does not replace the Tailscale login", async () => {
    const { token } = await addDevice(phone, paths, new Date());
    const as = (login: string) =>
      send(
        request(ACCOUNTS, { ...bearer(token), "tailscale-user-login": login }),
        remote(TAILSCALE),
      );
    expect((await as("owner@example.com")).status).toBe(200);
    expect((await as("guest@example.com")).status).toBe(403);
  });

  test("changing and removing a device count from its next request", async () => {
    const { token, device } = await addDevice(phone, paths, new Date());
    const now = () => checkCaller(request(ACCOUNTS, bearer(token)), remote(), paths.ledgerDb);
    await setMayChange(device.id, false, paths, new Date());
    expect(now()).toEqual({ mayChange: false });
    await removeDevice(device.id, setup(), new Date());
    expect(now()).toMatchObject({ status: 401 });
    await expect(removeDevice(device.id, setup(), new Date())).rejects.toThrow("no device");
  });

  test("the ledger holds no token and no code", async () => {
    const { token } = await addDevice(phone, paths, new Date());
    const code = await newCode();
    const kept = JSON.stringify([rows("SELECT * FROM devices"), rows("SELECT * FROM pairings")]);
    expect(kept).toContain("Sample phone");
    expect(kept).not.toContain(token);
    expect(kept).not.toContain(code);
  });

  test("a visit is written once an hour, and a busy ledger does not fail it", async () => {
    const { token } = await addDevice(phone, paths, new Date());
    const visit = async () => (await send(request(ACCOUNTS, bearer(token)))).status;
    const seen = () => rows<{ at: string | null }>("SELECT last_seen_at AS at FROM devices")[0]?.at;
    const set = (at: string) => {
      const db = openLedger(paths.ledgerDb);
      db.query("UPDATE devices SET last_seen_at = ?").run(at);
      db.close();
    };
    const release = holdLedger();
    expect(await visit()).toBe(200);
    release();
    expect(seen()).toBeNull();
    expect(await visit()).toBe(200);
    expect(seen()).toBeString();

    const recent = new Date(Date.now() - 50 * 60_000).toISOString();
    set(recent);
    await visit();
    expect(seen()).toBe(recent);
    const old = new Date(Date.now() - 70 * 60_000).toISOString();
    set(old);
    await visit();
    expect(seen()).not.toBe(old);
  });
});

describe("the first token", () => {
  test("is a device that only reads, and removing it restarts the server", async () => {
    keychain = FIRST;
    writeFileSync(paths.configFile, "");
    const { device } = await addDevice(phone, paths, new Date());
    expect((await allDevices(paths, system)).map((d) => d.id)).toEqual(["first", device.id]);
    await expect(setMayChange("first", true, paths, new Date())).rejects.toThrow("only read");

    await Bun.write(paths.serverAgentPlist, "");
    // From source the server could not be started again, so the token stays.
    await expect(removeDevice("first", { ...setup(), binary: null }, new Date())).rejects.toThrow(
      "compiled",
    );
    expect(keychain).toBe(FIRST);

    await removeDevice("first", setup(), new Date());
    expect(keychain).toBeNull();
    expect(system.calls.some((call) => call.startsWith("bootstrap"))).toBe(true);
    expect((await allDevices(paths, system)).map((d) => d.id)).toEqual([device.id]);
    await expect(removeDevice("first", setup(), new Date())).rejects.toThrow("no device");
  });
});

describe("pairing", () => {
  test("trades a code for a token, once", async () => {
    const code = await newCode();
    const paired = await pair(withCode(code));
    expect(paired.status).toBe(200);
    expect(paired.headers.get("cache-control")).toBe("no-store");
    // biome-ignore lint/suspicious/noExplicitAny: checked field by field
    const body = (await paired.json()) as any;
    expect(body).toEqual({
      token: expect.stringMatching(/^pb_[\w-]{43}$/),
      device: { id: expect.any(String), name: "Sample phone", may_change: true },
    });
    expect((await send(request(ACCOUNTS, bearer(body.token)))).status).toBe(200);
    expect(rows("SELECT * FROM pairings")).toEqual([]);

    const expired = await newCode(new Date(Date.now() - 5 * 60_000));
    const refused = await Promise.all(
      [code, expired, "wrong", ""].map(async (each) => {
        const answer = await pair(withCode(each));
        return [answer.status, await answer.text(), [...answer.headers]];
      }),
    );
    expect(refused[0]?.[0]).toBe(401);
    for (const answer of refused) expect(answer).toEqual(refused[0] ?? []);
    expect(rows("SELECT * FROM devices")).toHaveLength(1);

    for (const secret of [code, expired, body.token, "Sample phone"]) {
      expect(logged.join("\n")).not.toContain(secret);
    }
    expect(logged[0]).toBe("remote POST /api/v1/pair 200");
  });

  test("of simultaneous requests with one code, one wins", async () => {
    const code = await newCode();
    // They all find the code, and then wait for the ledger together.
    const release = holdLedger();
    const answers = Array.from({ length: 5 }, () => pair(withCode(code)));
    await Bun.sleep(120);
    expect(rows("SELECT * FROM devices")).toEqual([]);
    release();
    const statuses = (await Promise.all(answers)).map((answer) => answer.status);
    expect(statuses.sort()).toEqual([200, 401, 401, 401, 401]);
    expect(rows("SELECT * FROM devices")).toHaveLength(1);
  });

  test("a stranger's code is refused without waiting for the ledger", async () => {
    const release = holdLedger();
    expect((await pair(withCode("wrong"))).status).toBe(401);
    release();
  });

  test("reads a small body of the right shape and nothing else", async () => {
    const code = await newCode();
    const long = JSON.stringify({ code, more: "x".repeat(2000) });
    const endless = new ReadableStream({
      pull: (controller) => controller.enqueue(new Uint8Array(600)),
    });
    for (const body of ["", "{", "null", '{"code":5}', JSON.stringify({ code, x: 1 }), long]) {
      expect((await pair(body)).status).toBe(400);
    }
    expect((await pair(endless)).status).toBe(400);
    expect((await send(request(PAIR))).status).toBe(405);
    expect((await pair(withCode(code))).status).toBe(200);
  });

  test("answers only at the exposed address, and there only to the login", async () => {
    const code = await newCode();
    const body = withCode(code);
    expect((await pair(body, remote(), { host: "evil.example" })).status).toBe(403);
    expect((await pair(body, LOCAL, { host: "127.0.0.1:7277" })).status).toBe(404);
    expect((await pair(body, remote(TAILSCALE))).status).toBe(403);
    const owner = { "tailscale-user-login": "owner@example.com" };
    expect((await pair(body, remote(TAILSCALE), owner)).status).toBe(200);
  });

  test("clears out codes that nobody used", async () => {
    await newCode(new Date(Date.now() - 10 * 60_000));
    expect(rows("SELECT * FROM pairings")).toHaveLength(1);
    await addDevice(phone, paths, new Date());
    expect(rows("SELECT * FROM pairings")).toEqual([]);
  });
});

test("a collector run works beside requests and leaves the devices alone", async () => {
  createMessagesDb(paths.messagesDb, []);
  const { token } = await addDevice(phone, paths, new Date());
  const code = await newCode();
  const [run, seen, paired] = await Promise.all([
    collect({ paths }),
    send(request(ACCOUNTS, bearer(token))),
    pair(withCode(code)),
  ]);
  expect([run.ok, seen.status, paired.status]).toEqual([true, 200, 200]);
  expect((await collect({ paths, rebuild: true })).ok).toBe(true);
  expect(rows("SELECT * FROM devices")).toHaveLength(2);
});

test("a ledger that is missing is not created", async () => {
  const empty = { ...paths, ledgerDb: `${paths.ledgerDb}-none` };
  await expect(addDevice(phone, empty, new Date())).rejects.toThrow("no ledger");
  expect(() => readFileSync(empty.ledgerDb)).toThrow();
});

test("passbook device adds, lists and removes", async () => {
  const lines: string[] = [];
  const options = { ...setup(), print: (line: string) => void lines.push(line) };
  await deviceCommand(["add", "Laptop"], options);
  await deviceCommand(["add", "Phone", "--allow-changes"], options);
  expect(lines[1]).toMatch(/^pb_/);
  const id = /as (dev_\w+)\./.exec(lines[0] ?? "")?.[1] ?? "";
  lines.length = 0;
  await deviceCommand(["list"], options);
  expect(lines.sort((a, b) => Number(b.includes("Laptop")) - Number(a.includes("Laptop")))).toEqual(
    [`${id}  Laptop  only reads  -`, expect.stringContaining("Phone  can make changes")],
  );
  await deviceCommand(["remove", id], options);
  expect(rows("SELECT * FROM devices")).toHaveLength(1);
  for (const args of [[], ["add"], ["add", "--x"], ["add", "a", "b"], ["remove"], ["list", "x"]]) {
    await expect(deviceCommand(args, options)).rejects.toThrow("usage");
  }
  await expect(deviceCommand(["add", " "], options)).rejects.toThrow("one line");
});
