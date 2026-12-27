import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { ledgerContents, type TestHome } from "../../test/helpers/home.ts";
import { createMessagesDb } from "../../test/helpers/messages-db.ts";
import { collect } from "../collect/index.ts";
import { EXAMPLE_CONFIG } from "../config.ts";
import { finishRun, migrate, openLedger, setMeta, startRun } from "../ledger/index.ts";
import type { Paths } from "../paths.ts";
import { registerCommand, setup, uninstall } from "./index.ts";
import { compiledBinary } from "./system.ts";
import { type FakeOptions, fakeSystem, setupHome } from "./testing.ts";

const BINARY = "/opt/passbook/passbook";

let home: TestHome;
let paths: Paths;
beforeEach(() => {
  ({ home, paths } = setupHome());
});
afterEach(() => home.cleanup());

/** Runs setup against a fake launchd, whose agent does a real collector run by default. */
async function runSetup(options: FakeOptions = {}, binary: string | null = BINARY) {
  const system = fakeSystem({ onStart: () => collect({ paths }), ...options });
  const lines: string[] = [];
  const error = await setup({ paths, binary, system, print: (line) => lines.push(line) }).then(
    () => null,
    (reason: Error) => reason.message,
  );
  return { system, lines, error };
}

/** Records a run as another process would. Leaves it unfinished without an outcome. */
function recordRun(outcome?: { ok: boolean; error: string | null }): void {
  const db = openLedger(paths.ledgerDb);
  migrate(db);
  const at = "2025-01-01T09:00:00.000Z";
  const id = startRun(db, at);
  const counts = { seen: 0, matched: 0, ignored: 0, unmatched: 0, rejected: 0 };
  if (outcome) finishRun(db, id, { ...counts, ...outcome, startedAt: at, finishedAt: at });
  db.close();
}

const verbs = (calls: string[]) => calls.map((call) => call.split(" ")[0]);

describe("setup", () => {
  test("installs the agent, checks its run and prints how to register the server", async () => {
    createMessagesDb(paths.messagesDb, [{ sender: "QNB", text: "Hello" }]);
    const { system, lines, error } = await runSetup();
    expect(error).toBeNull();
    expect(lines).toEqual([
      `Wrote an example config to ${paths.configFile}`,
      `Installed the background collector: ${paths.launchAgentPlist}`,
      "Waiting for its first run",
      "It can read Messages. New messages in that run: 1",
      "",
      "To add passbook to Claude Code, run:",
      `  ${registerCommand(BINARY, paths)}`,
    ]);
    expect(verbs(system.calls)).toEqual(["enable", "bootstrap", "kickstart"]);
    expect(readFileSync(paths.configFile, "utf8")).toBe(EXAMPLE_CONFIG);
    expect(readFileSync(paths.launchAgentPlist, "utf8")).toContain(`<string>${BINARY}</string>`);
    expect(statSync(paths.launchAgentPlist).mode & 0o777).toBe(0o644);
    expect(statSync(paths.dataDir).mode & 0o777).toBe(0o700);
    expect(existsSync(paths.logDir)).toBe(true);
  });

  test("again replaces the agent and keeps the config and the ledger", async () => {
    createMessagesDb(paths.messagesDb, [{ sender: "QNB", text: "Hello" }]);
    home.writeConfig('timezone = "Asia/Dubai"\n');
    await runSetup();
    const before = ledgerContents(paths.ledgerDb);
    const { system, lines, error } = await runSetup({ loaded: true });
    expect(error).toBeNull();
    expect(lines[0]).toBe(`Kept the config at ${paths.configFile}`);
    expect(lines[1]).toBe(`Replaced the background collector: ${paths.launchAgentPlist}`);
    expect(verbs(system.calls)).toEqual(["bootout", "enable", "bootstrap", "kickstart"]);
    expect(readFileSync(paths.configFile, "utf8")).toBe('timezone = "Asia/Dubai"\n');
    expect(ledgerContents(paths.ledgerDb)).toEqual(before);
  });

  test("asks for Full Disk Access when the agent's run lacked it", async () => {
    const { system, lines, error } = await runSetup({
      onStart: () => recordRun({ ok: false, error: "MessagesPermissionError" }),
    });
    expect(error).toBe(
      "the background collector may not read Messages. In System Settings, Privacy & Security, " +
        `Full Disk Access, add and turn on ${BINARY}, then run \`passbook setup\` again`,
    );
    expect(system.calls.at(-1)).toStartWith("open x-apple.systempreferences:");
    expect(lines.at(-1)).toBe("Waiting for its first run");
  });

  test("names any other failure of the run, without opening System Settings", async () => {
    // There is no Messages database in this home.
    const missing = await runSetup();
    expect(missing.error).toStartWith(`there is no Messages database at ${paths.messagesDb}.`);
    const other = await runSetup({ onStart: () => recordRun({ ok: false, error: "PackError" }) });
    expect(other.error).toBe(
      `the background collector failed with PackError. See ${paths.collectLog}, then run ` +
        "`passbook setup` again",
    );
    expect(verbs([...missing.system.calls, ...other.system.calls])).not.toContain("open");
  });

  test("does not take an earlier run, or the old agent's last one, for the new agent's", async () => {
    recordRun({ ok: true, error: null });
    let finished = false;
    const { error } = await runSetup({
      loaded: true,
      stopsAfter: 500,
      onStart: () => {},
      onSleep: () => {
        // The old agent finishes a run while launchd is stopping it.
        if (!finished) recordRun({ ok: true, error: null });
        finished = true;
      },
    });
    expect(finished).toBe(true);
    expect(error).toStartWith("the background collector recorded no run within 90 seconds. See ");
  });

  test("waits for a run that takes a while", async () => {
    const { error, system } = await runSetup({
      onStart: () => {},
      onSleep: (clock) => {
        if (clock === 30_000) recordRun({ ok: true, error: null });
      },
    });
    expect(error).toBeNull();
    expect(system.clock).toBe(30_000);
  });

  test("says when the run started but did not finish", async () => {
    const { error } = await runSetup({ onStart: () => recordRun() });
    expect(error).toStartWith(
      "the background collector started but did not finish within 90 seconds.",
    );
  });

  test("refuses to install from source, as root or off macOS, before it changes anything", async () => {
    // Tests run from source, so this is what the command passes.
    expect(compiledBinary()).toBeNull();
    const source = await runSetup({}, compiledBinary());
    expect(source.error).toContain("Run `bun run build`, then `dist/passbook setup`");
    const root = await runSetup({ uid: 0 });
    expect(root.error).toStartWith("run setup as yourself, not as root");
    const linux = await runSetup({ platform: "linux" });
    expect(linux.error).toBe("setup works only on macOS");
    for (const { system, lines } of [source, root, linux]) {
      expect(system.calls).toEqual([]);
      expect(lines).toEqual([]);
    }
    expect(existsSync(paths.dataDir)).toBe(false);
    expect(existsSync(paths.configFile)).toBe(false);
    expect(existsSync(dirname(paths.launchAgentPlist))).toBe(false);
  });

  test("stops before touching the agent when the config or the ledger is unusable", async () => {
    home.writeConfig("timezone = 3\n");
    const config = await runSetup({ loaded: true });
    expect(config.error).toStartWith("config.toml: timezone ");
    home.writeConfig("");
    const db = openLedger(paths.ledgerDb);
    migrate(db);
    setMeta(db, "schema_version", "999");
    db.close();
    const ledger = await runSetup({ loaded: true });
    expect(ledger.error).toStartWith("the ledger has schema 999");
    expect([...config.system.calls, ...ledger.system.calls]).toEqual([]);
  });

  test("the register command quotes paths and carries overrides", () => {
    expect(registerCommand("/My Apps/it's/passbook", paths)).toBe(
      "claude mcp add passbook --scope user " +
        `-e PASSBOOK_MESSAGES_DB=${paths.messagesDb} -e PASSBOOK_DATA_DIR=${paths.dataDir} ` +
        `-e PASSBOOK_CONFIG_DIR=${paths.configDir} -- '/My Apps/it'\\''s/passbook' mcp`,
    );
  });
});

describe("uninstall", () => {
  async function runUninstall(options: FakeOptions = {}) {
    const system = fakeSystem(options);
    const lines: string[] = [];
    await uninstall({ paths, system, print: (line) => lines.push(line) });
    return { system, lines };
  }

  test("removes the agent and leaves the ledger and config", async () => {
    recordRun({ ok: true, error: null });
    home.writeConfig("# mine\n");
    const before = readFileSync(paths.ledgerDb);
    mkdirSync(dirname(paths.launchAgentPlist));
    writeFileSync(paths.launchAgentPlist, "plist");
    const { system, lines } = await runUninstall({ loaded: true });
    expect(lines).toEqual([
      "Removed the background collector",
      `Left the ledger at ${paths.ledgerDb}`,
      `Left the config at ${paths.configFile}`,
    ]);
    expect(verbs(system.calls)).toEqual(["bootout"]);
    expect(existsSync(paths.launchAgentPlist)).toBe(false);
    expect(readFileSync(paths.ledgerDb)).toEqual(before);
    expect(readFileSync(paths.configFile, "utf8")).toBe("# mine\n");
    const again = await runUninstall();
    expect(again.lines[0]).toBe("The background collector was not installed");
    expect(again.system.calls).toEqual([]);
  });

  test("keeps the plist when the agent will not unload", async () => {
    mkdirSync(dirname(paths.launchAgentPlist));
    writeFileSync(paths.launchAgentPlist, "plist");
    const failing = { bootout: { code: 1, problem: "Operation not permitted" } };
    expect(runUninstall({ loaded: true, failing })).rejects.toThrow("Operation not permitted");
    expect(existsSync(paths.launchAgentPlist)).toBe(true);
  });

  test("works only on macOS", () => {
    expect(runUninstall({ platform: "linux" })).rejects.toThrow("uninstall works only on macOS");
  });
});

test("a compiled binary knows its real path, through a symlink too", async () => {
  const entry = join(home.dir, "entry.ts");
  const built = join(home.dir, "built");
  const module = JSON.stringify(join(import.meta.dir, "system.ts"));
  writeFileSync(entry, `import { compiledBinary } from ${module};\nconsole.log(compiledBinary());`);
  const build = Bun.spawnSync(
    [process.execPath, "build", "--compile", entry, "--outfile", built],
    // Bun leaves a temporary file in the working directory while it compiles.
    { cwd: home.dir },
  );
  expect(build.exitCode).toBe(0);
  symlinkSync(built, join(home.dir, "link"));
  const result = Bun.spawnSync([join(home.dir, "link")]);
  expect(result.stdout.toString()).toBe(`${realpathSync(built)}\n`);
}, 30_000);
