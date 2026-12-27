import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestHome } from "../../test/helpers/home.ts";
import { LAUNCH_AGENT_LABEL, type Paths, resolvePaths } from "../paths.ts";
import { agentPlist, loadAgent, pathOverrides, startAgent, unloadAgent } from "./agent.ts";
import { fakeSystem, setupHome } from "./testing.ts";

const AWKWARD = `/Volumes/A & B/<it's "mine">/passbook`;

let home: TestHome;
let paths: Paths;
beforeEach(() => {
  ({ home, paths } = setupHome());
});
afterEach(() => home.cleanup());

describe("the plist", () => {
  test("escapes what XML would read as markup", () => {
    const xml = agentPlist(AWKWARD, paths);
    expect(xml).toContain(`<string>/Volumes/A &amp; B/&lt;it's "mine"&gt;/passbook</string>`);
  });

  test("carries the path overrides, made absolute, and none for the default paths", () => {
    expect(agentPlist("/bin/passbook", resolvePaths({}))).not.toContain("EnvironmentVariables");
    expect(pathOverrides(resolvePaths({}))).toEqual({});
    expect(
      pathOverrides(resolvePaths({ PASSBOOK_DATA_DIR: "data", PASSBOOK_CONFIG_DIR: "/config" })),
    ).toEqual({ PASSBOOK_DATA_DIR: join(process.cwd(), "data"), PASSBOOK_CONFIG_DIR: "/config" });
  });

  test.skipIf(process.platform !== "darwin")("is one macOS reads as intended", () => {
    const file = join(home.dir, "agent.plist");
    writeFileSync(file, agentPlist(AWKWARD, paths));
    const lint = Bun.spawnSync(["/usr/bin/plutil", "-lint", file]);
    expect(lint.exitCode).toBe(0);
    const json = Bun.spawnSync(["/usr/bin/plutil", "-convert", "json", "-o", "-", file]);
    expect(JSON.parse(json.stdout.toString())).toEqual({
      Label: LAUNCH_AGENT_LABEL,
      ProgramArguments: [AWKWARD, "collect"],
      EnvironmentVariables: {
        PASSBOOK_MESSAGES_DB: paths.messagesDb,
        PASSBOOK_DATA_DIR: paths.dataDir,
        PASSBOOK_CONFIG_DIR: paths.configDir,
      },
      WatchPaths: [paths.messagesDb, `${paths.messagesDb}-wal`],
      StartInterval: 900,
      ThrottleInterval: 10,
      StandardOutPath: paths.collectLog,
      StandardErrorPath: paths.collectLog,
    });
  });
});

describe("launchctl", () => {
  const target = `gui/501/${LAUNCH_AGENT_LABEL}`;

  test("unloading waits until launchd has let go", async () => {
    const system = fakeSystem({ loaded: true, stopsAfter: 1000 });
    expect(await unloadAgent(system)).toBe(true);
    expect(system.loaded).toBe(false);
    expect(system.clock).toBeGreaterThanOrEqual(1000);
    expect(system.calls).toEqual([`bootout ${target}`]);
  });

  test("unloading does nothing when the agent is not loaded", async () => {
    const system = fakeSystem();
    expect(await unloadAgent(system)).toBe(false);
    expect(system.calls).toEqual([]);
  });

  test("an agent that will not unload is an error", async () => {
    const failing = { bootout: { code: 1, problem: "Operation not permitted" } };
    const system = fakeSystem({ loaded: true, failing });
    expect(unloadAgent(system)).rejects.toThrow(
      "could not unload the background collector: Operation not permitted",
    );
  });

  test("loading enables the agent first and reports a refusal", async () => {
    const system = fakeSystem();
    await loadAgent(system, "/a.plist");
    expect(system.calls).toEqual([`enable ${target}`, "bootstrap gui/501 /a.plist"]);
    const refusing = fakeSystem({ failing: { bootstrap: { code: 5, problem: "" } } });
    expect(loadAgent(refusing, "/a.plist")).rejects.toThrow(
      "could not load the background collector: launchctl exited with 5",
    );
  });

  test("a run that is already going counts as started", async () => {
    await startAgent(fakeSystem({ failing: { kickstart: { code: 37, problem: "in progress" } } }));
    const failing = { kickstart: { code: 3, problem: "No such process" } };
    expect(startAgent(fakeSystem({ failing }))).rejects.toThrow("No such process");
  });
});
