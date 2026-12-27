// `passbook expose cloudflare` against a stand-in for cloudflared, launchd and the Keychain.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { TestHome } from "../../test/helpers/home.ts";
import { migrate, openLedger } from "../ledger/index.ts";
import type { Paths } from "../paths.ts";
import { type FakeSystem, fakeSystem, setupHome } from "../setup/testing.ts";
import { parseHostname } from "./cloudflare.ts";
import { expose, exposeOff, removeServer } from "./expose.ts";
import { readExposure } from "./state.ts";

const HOST = "passbook.example.com";
const TUNNEL_ID = "6ff42ae2-765d-4adf-8112-31c55c1551ef";
const NOT_SIGNED_IN =
  "ERR Cannot determine default origin certificate path. Error locating origin cert";

let home: TestHome;
let paths: Paths;
let system: FakeSystem;
let lines: string[];
/** What was asked of cloudflared, without the parts that vary. */
let asked: string[];
let signedIn: boolean;
/** The domain cloudflared is signed in to. */
let zone: string;
let connects: boolean;
let token: string | null;

beforeEach(() => {
  ({ home, paths } = setupHome());
  const db = openLedger(paths.ledgerDb);
  migrate(db);
  db.close();
  lines = [];
  asked = [];
  signedIn = true;
  zone = "example.com";
  connects = true;
  token = null;
  system = fakeSystem({
    which: (program) => (program === "cloudflared" ? "/bin/cloudflared" : null),
    onLoad: (agent) => {
      if (agent === "tunnelLoaded" && connects) writeFileSync(paths.tunnelPid, "1");
    },
    getJson: async (url) => {
      if (!system.serverLoaded) return null;
      if (url.startsWith("https:")) return { ok: true };
      return { name: "passbook", exposed: readExposure(paths.exposeFile)?.mode ?? null };
    },
    run: async ([program, , ...args], options) => {
      const ok = (stdout = "", problem = "") => ({ code: 0, stdout, problem });
      if (program === "/usr/bin/security") {
        if (options?.stdin === undefined) {
          return token === null ? { code: 44, stdout: "", problem: "none" } : ok(token);
        }
        token = /-w (\S+)\n$/.exec(options.stdin)?.[1] ?? null;
        return ok();
      }
      asked.push(args[0] === "create" ? "create" : args.join(" "));
      if (!signedIn) return { code: 1, stdout: "", problem: NOT_SIGNED_IN };
      if (args[0] === "create") {
        const file = args[2] ?? "";
        if (existsSync(file)) return { code: 1, stdout: "", problem: "file exists" };
        writeFileSync(file, JSON.stringify({ TunnelID: TUNNEL_ID, TunnelSecret: "made-up" }));
        return ok("", "Created tunnel");
      }
      const host = args[3] ?? "";
      const name = host.endsWith(zone) ? host : `${host}.${zone}`;
      return ok("", `INF Added CNAME ${name} which will route to this tunnel`);
    },
  });
});
afterEach(() => home.cleanup());

const options = () => ({
  paths,
  binary: "/opt/passbook",
  system,
  print: (line: string) => void lines.push(line),
});
const start = (host = HOST) => expose({ mode: "cloudflare", host }, options());

test("makes a tunnel of its own and runs it with the token in force", async () => {
  await start();
  expect(asked).toEqual(["create", `route dns ${TUNNEL_ID} ${HOST}`]);
  expect(JSON.parse(readFileSync(paths.tunnelConfig, "utf8"))).toEqual({
    tunnel: TUNNEL_ID,
    "credentials-file": paths.tunnelCredentials,
    ingress: [{ hostname: HOST, service: "http://127.0.0.1:7278" }, { service: "http_status:404" }],
  });
  expect(statSync(paths.tunnelCredentials).mode & 0o777).toBe(0o600);
  expect(system.tunnelLoaded).toBe(true);
  expect(token).toMatch(/^pb_/);
  expect(readExposure(paths.exposeFile)).toMatchObject({ mode: "cloudflare", host: HOST });
  expect(lines.join("\n")).toContain(`https://${HOST}/mcp`);
  expect(lines.join("\n")).not.toContain(token ?? "?");
  // Anything above this level can put a request's filters in the log.
  expect(readFileSync(paths.tunnelAgentPlist, "utf8")).toMatch(
    /--loglevel<\/string>\s*<string>fatal/,
  );
});

test("off stops the tunnel and keeps it for next time", async () => {
  await start();
  await exposeOff(options());
  expect(system.tunnelLoaded).toBe(false);
  expect(system.serverLoaded).toBe(true);
  expect(existsSync(paths.tunnelAgentPlist)).toBe(false);
  expect(lines.join("\n")).toContain(`DNS record of ${HOST} is still in Cloudflare`);

  asked = [];
  await start();
  // Routed again, in case the record was deleted meanwhile.
  expect(asked).toEqual([`route dns ${TUNNEL_ID} ${HOST}`]);
});

test("the account certificate is needed only for a new host name", async () => {
  await start();
  signedIn = false;
  await start();
  expect(system.tunnelLoaded).toBe(true);
  expect(start("other.example.com")).rejects.toThrow("cloudflared tunnel login");
});

describe("a failure", () => {
  test("to sign in changes nothing", async () => {
    signedIn = false;
    expect(start()).rejects.toThrow("Run `cloudflared tunnel login`");
    expect(existsSync(paths.exposeFile)).toBe(false);
    expect(system.calls).toEqual([]);
  });

  test("from the wrong domain names the record it made", async () => {
    zone = "elsewhere.org";
    expect(start()).rejects.toThrow(`made ${HOST}.elsewhere.org instead`);
    expect(readExposure(paths.exposeFile)).toBeNull();
  });

  test("to connect leaves nothing exposed or running", async () => {
    connects = false;
    const failed = await start().catch((error: Error) => error.message);
    expect(failed).toContain("did not connect");
    expect(readExposure(paths.exposeFile)).toBeNull();
    expect(system.tunnelLoaded).toBe(false);
    expect(system.serverLoaded).toBe(true);
  });
});

test("a connection from an earlier run does not pass for this one", async () => {
  writeFileSync(paths.tunnelPid, "1");
  connects = false;
  expect(start()).rejects.toThrow("did not connect");
});

test("removing the server stops the tunnel, even without cloudflared", async () => {
  await start();
  system.which = () => null;
  await removeServer({ paths, system, print: options().print });
  expect(system.tunnelLoaded).toBe(false);
  expect(system.serverLoaded).toBe(false);
});

describe("the host name", () => {
  test.each(["passbook.example.com", "Example.COM", "a-b.c.example.co.uk", "x.xn--p1ai"])(
    "%s is one",
    (name) => {
      expect(parseHostname(name)).toBe(name.toLowerCase());
    },
  );
  test.each([
    "",
    "localhost",
    "https://a.example.com",
    "a.example.com/x",
    "a.example.com:8443",
    "*.example.com",
    "-f.example.com",
    "--overwrite-dns",
    "a..example.com",
    "127.0.0.1",
    "a b.example.com",
  ])("%j is not", (name) => {
    expect(() => parseHostname(name)).toThrow("give a host name");
  });
});
