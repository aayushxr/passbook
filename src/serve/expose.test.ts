// `passbook expose` against a stand-in for launchd, Tailscale, the Keychain and the network.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { TestHome } from "../../test/helpers/home.ts";
import { migrate, openLedger } from "../ledger/index.ts";
import type { Paths } from "../paths.ts";
import type { CommandOutput } from "../setup/system.ts";
import { type FakeSystem, fakeSystem, setupHome } from "../setup/testing.ts";
import { expose, exposeOff, exposeStatus, removeServer, showToken } from "./expose.ts";
import { installServer } from "./install.ts";
import { readExposure } from "./state.ts";

const HOST = "mac.example.ts.net";
const TARGET = "http://127.0.0.1:7278";

let home: TestHome;
let paths: Paths;
let system: FakeSystem;
let lines: string[];
/** Every command that changes something in Tailscale, and each Keychain write. */
let changes: string[];
let token: string | null;
let ports: Record<string, { proxy: string; isPublic: boolean }>;
let tags: string[] | undefined;
/** Makes the next `serve` or `funnel` fail with this. */
let refusal: string | null;

const ok = (stdout: unknown = ""): CommandOutput => ({
  code: 0,
  problem: "",
  stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout),
});

async function run(command: string[], options?: { stdin?: string }): Promise<CommandOutput> {
  const [program, verb = "", ...args] = command;
  if (program === "/usr/bin/security") {
    if (verb === "find-generic-password") {
      return token === null ? { code: 44, problem: "not found", stdout: "" } : ok(`${token}\n`);
    }
    token = /-w (\S+)\n$/.exec(options?.stdin ?? "")?.[1] ?? null;
    changes.push(command.join(" "));
    return ok();
  }
  if (verb === "status") {
    return ok({
      BackendState: "Running",
      Self: { DNSName: `${HOST}.`, UserID: 7, Tags: tags },
      User: { "7": { LoginName: "owner@example.com" }, "8": { LoginName: "guest@example.com" } },
    });
  }
  if (args[0] === "status") {
    const entries = Object.entries(ports);
    return ok({
      TCP: Object.fromEntries(entries.map(([port]) => [port, { HTTPS: true }])),
      Web: Object.fromEntries(
        entries.map(([port, { proxy }]) => [
          `${HOST}:${port}`,
          { Handlers: { "/": { Proxy: proxy } } },
        ]),
      ),
      AllowFunnel: Object.fromEntries(
        entries.filter(([, p]) => p.isPublic).map(([port]) => [`${HOST}:${port}`, true]),
      ),
    });
  }
  changes.push([verb, ...args].join(" "));
  if (refusal !== null && args.at(-1) !== "off") return { code: 1, problem: refusal, stdout: "" };
  const port = args.find((arg) => arg.startsWith("--https="))?.slice(8) ?? "";
  if (args.at(-1) === "off") delete ports[port];
  else ports[port] = { proxy: args.at(-1) ?? "", isPublic: verb === "funnel" };
  return ok();
}

/** The server answers when its agent is loaded, with what is in the file by then. */
async function getJson(url: string): Promise<unknown> {
  if (!system.serverLoaded) return null;
  if (url.startsWith("https:")) return { ok: true };
  return { name: "passbook", exposed: readExposure(paths.exposeFile)?.mode ?? null };
}

beforeEach(() => {
  ({ home, paths } = setupHome());
  const db = openLedger(paths.ledgerDb);
  migrate(db);
  db.close();
  system = fakeSystem({ run, getJson, which: () => "/bin/tailscale" });
  lines = [];
  changes = [];
  token = null;
  ports = {};
  tags = undefined;
  refusal = null;
});
afterEach(() => home.cleanup());

const options = () => ({
  paths,
  binary: "/opt/passbook",
  system,
  print: (line: string) => void lines.push(line),
});

describe("expose tailscale", () => {
  test("lets in the owner of this Mac and nobody else", async () => {
    await expose({ mode: "tailscale", httpsPort: 443 }, options());
    expect(readExposure(paths.exposeFile)).toEqual({
      mode: "tailscale",
      host: HOST,
      httpsPort: 443,
      targetPort: 7278,
      login: "owner@example.com",
    });
    expect(statSync(paths.exposeFile).mode & 0o777).toBe(0o600);
    expect(ports).toEqual({ "443": { proxy: TARGET, isPublic: false } });
    expect(changes).toEqual([`serve --bg --https=443 ${TARGET}`]);
    expect(token).toBeNull();
    expect(lines.join("\n")).toContain(`https://${HOST}/mcp`);
    expect(readFileSync(paths.serverAgentPlist, "utf8")).toContain("<string>serve</string>");
  });

  test("leaves a port that something else uses alone", async () => {
    ports["443"] = { proxy: "http://127.0.0.1:3000", isPublic: false };
    expect(expose({ mode: "tailscale", httpsPort: 443 }, options())).rejects.toThrow(
      "already uses HTTPS port 443",
    );
    await expose({ mode: "tailscale", httpsPort: 8443 }, options());
    expect(ports["443"]?.proxy).toBe("http://127.0.0.1:3000");
    expect(lines.join("\n")).toContain(`https://${HOST}:8443/mcp`);
  });

  test("needs a device that belongs to a person", async () => {
    tags = ["tag:server"];
    expect(expose({ mode: "tailscale", httpsPort: 443 }, options())).rejects.toThrow("tagged");
  });
});

describe("expose funnel", () => {
  test("needs no token, and makes none", async () => {
    await expose({ mode: "funnel", httpsPort: 443 }, options());
    expect(token).toBeNull();
    expect(ports["443"]?.isPublic).toBe(true);
    expect(lines.join("\n")).toContain("passbook device add");
    expect(lines.join("\n")).not.toContain("expose token");
  });

  test("keeps the token from before, and off the command line and the screen", async () => {
    await showToken(true, options());
    const before = token;
    expect(before).toMatch(/^pb_[\w-]{43}$/);
    lines = [];
    await expose({ mode: "funnel", httpsPort: 443 }, options());
    expect(token).toBe(before);
    expect(lines.join("\n")).toContain("expose token");
    expect(changes.join("\n")).not.toContain(token ?? "?");
    expect(lines.join("\n")).not.toContain(token ?? "?");
    expect(readFileSync(paths.exposeFile, "utf8")).not.toContain(token ?? "?");
  });

  test("a failure exposes nothing and passes on the page to visit", async () => {
    refusal = "Funnel is not enabled. Visit: https://login.tailscale.com/f/funnel?node=x";
    const failed = await expose({ mode: "funnel", httpsPort: 443 }, options()).catch(
      (e: Error) => e.message,
    );
    expect(failed).toContain("https://login.tailscale.com/f/funnel?node=x");
    expect(readExposure(paths.exposeFile)).toBeNull();
    expect(ports).toEqual({});
  });
});

test("going from public to private ends the public address first", async () => {
  await expose({ mode: "funnel", httpsPort: 8443 }, options());
  changes = [];
  await expose({ mode: "tailscale", httpsPort: 443 }, options());
  expect(changes).toEqual(["funnel --https=8443 off", `serve --bg --https=443 ${TARGET}`]);
  expect(ports).toEqual({ "443": { proxy: TARGET, isPublic: false } });
});

describe("expose off", () => {
  test("removes the address and keeps the server", async () => {
    await expose({ mode: "funnel", httpsPort: 443 }, options());
    await exposeOff(options());
    expect(ports).toEqual({});
    expect(existsSync(paths.exposeFile)).toBe(false);
    expect(system.serverLoaded).toBe(true);
    await exposeOff(options());
    expect(lines.at(-1)).toBe("Nothing is exposed");
  });

  test("removes the address made before the port in the config changed", async () => {
    await expose({ mode: "tailscale", httpsPort: 443 }, options());
    home.writeConfig("[server]\nport = 9000\n");
    await exposeOff(options());
    expect(ports).toEqual({});
  });

  test("does not touch an address that is no longer passbook's", async () => {
    await expose({ mode: "tailscale", httpsPort: 443 }, options());
    ports["443"] = { proxy: "http://127.0.0.1:3000", isPublic: false };
    await exposeOff(options());
    expect(ports["443"]?.proxy).toBe("http://127.0.0.1:3000");
  });

  test("closes the server's side even when Tailscale is gone", async () => {
    await expose({ mode: "funnel", httpsPort: 443 }, options());
    system.run = async () => ({ code: 1, problem: "not running", stdout: "" });
    expect(exposeOff(options())).rejects.toThrow("not running");
    await Bun.sleep(0);
    expect(readExposure(paths.exposeFile)).toBeNull();
  });
});

test("removing the server ends the exposure too", async () => {
  await expose({ mode: "tailscale", httpsPort: 443 }, options());
  await removeServer({ paths, system, print: options().print });
  expect(ports).toEqual({});
  expect(system.serverLoaded).toBe(false);
  expect(existsSync(paths.serverAgentPlist)).toBe(false);
});

test("the token can be shown and replaced", async () => {
  expect(showToken(false, options())).rejects.toThrow("no first token");
  await showToken(true, options());
  const first = token;
  await showToken(false, options());
  expect(lines.at(-1)).toBe(first ?? "?");
  await showToken(true, options());
  expect(token).not.toBe(first);
  expect(lines.at(-1)).toBe(token ?? "?");
});

test("status says what is running and who can reach it", async () => {
  await exposeStatus(options());
  expect(lines[0]).toContain("not running");
  await installServer(options());
  await expose({ mode: "tailscale", httpsPort: 443 }, options());
  lines = [];
  await exposeStatus(options());
  expect(lines[0]).toContain("http://127.0.0.1:7277");
  expect(lines[1]).toContain("owner@example.com");
});

test("a damaged state file exposes nothing", () => {
  for (const text of ["", "{", '{"mode":"funnel"}', '{"mode":"open","host":"x"}']) {
    writeFileSync(paths.exposeFile, text);
    expect(readExposure(paths.exposeFile)).toBeNull();
  }
});
