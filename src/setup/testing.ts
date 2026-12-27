// Stand-ins for launchd and the clock, and paths that all sit in a temporary directory.

import { join } from "node:path";
import { type TestHome, testHome } from "../../test/helpers/home.ts";
import type { Paths } from "../paths.ts";
import type { CommandResult, System } from "./system.ts";

/** `testHome()` leaves the log and the plist in the real home directory. This does not. */
export function setupHome(): { home: TestHome; paths: Paths } {
  const home = testHome();
  const logDir = join(home.dir, "Logs");
  const paths = {
    ...home.paths,
    logDir,
    collectLog: join(logDir, "collect.log"),
    launchAgentPlist: join(home.dir, "LaunchAgents", "agent.plist"),
  };
  return { home, paths };
}

const OK: CommandResult = { code: 0, problem: "" };

export interface FakeSystem extends System {
  loaded: boolean;
  /** Every `launchctl` verb but `print`, and every `open`, in order. */
  calls: string[];
  /** Milliseconds slept. */
  clock: number;
}

export interface FakeOptions {
  loaded?: boolean;
  platform?: string;
  uid?: number;
  /** What the agent does when it is started. */
  onStart?: () => unknown;
  /** Called on each sleep, with the milliseconds slept so far. */
  onSleep?: (clock: number) => unknown;
  /** Milliseconds between `bootout` and the agent being gone. */
  stopsAfter?: number;
  /** Verbs that fail, with what launchctl says. */
  failing?: Record<string, CommandResult>;
}

export function fakeSystem(options: FakeOptions = {}): FakeSystem {
  let gone = Number.POSITIVE_INFINITY;
  const system: FakeSystem = {
    platform: options.platform ?? "darwin",
    uid: options.uid ?? 501,
    loaded: options.loaded ?? false,
    calls: [],
    clock: 0,
    now: () => system.clock,
    async sleep(ms) {
      system.clock += ms;
      await options.onSleep?.(system.clock);
    },
    async open(url) {
      system.calls.push(`open ${url}`);
      return OK;
    },
    async launchctl(args) {
      const verb = args[0] ?? "";
      if (system.clock >= gone) {
        system.loaded = false;
        gone = Number.POSITIVE_INFINITY;
      }
      if (verb === "print") return system.loaded ? OK : { code: 113, problem: "not found" };
      system.calls.push(args.join(" "));
      const failure = options.failing?.[verb];
      if (failure) return failure;
      if (verb === "bootout") gone = system.clock + (options.stopsAfter ?? 0);
      if (verb === "bootstrap") system.loaded = true;
      if (verb === "kickstart") await options.onStart?.();
      return OK;
    },
  };
  return system;
}
