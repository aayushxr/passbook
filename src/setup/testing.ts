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
    serverLog: join(logDir, "serve.log"),
    serverAgentPlist: join(home.dir, "LaunchAgents", "server.plist"),
    tunnelLog: join(logDir, "tunnel.log"),
    tunnelAgentPlist: join(home.dir, "LaunchAgents", "tunnel.plist"),
  };
  return { home, paths };
}

const OK: CommandResult = { code: 0, problem: "" };

export interface FakeSystem extends System {
  /** Whether the collector is loaded. */
  loaded: boolean;
  /** Whether the server is. */
  serverLoaded: boolean;
  /** Whether the Cloudflare tunnel is. */
  tunnelLoaded: boolean;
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
  /** What any agent does when it is loaded. */
  onLoad?: (agent: AgentKey) => void;
  /** Called on each sleep, with the milliseconds slept so far. */
  onSleep?: (clock: number) => unknown;
  /** Milliseconds between `bootout` and the agent being gone. */
  stopsAfter?: number;
  /** Verbs that fail, with what launchctl says. */
  /** Answers commands other than launchctl. By default no program is installed. */
  run?: System["run"];
  which?: System["which"];
  getJson?: System["getJson"];
  failing?: Record<string, CommandResult>;
}

type AgentKey = "loaded" | "serverLoaded" | "tunnelLoaded";

/** The agent that a launchd target or the path of a plist names. */
function agentKey(name: string): AgentKey {
  if (/serve(r\.plist)?$/.test(name)) return "serverLoaded";
  return /tunnel(\.plist)?$/.test(name) ? "tunnelLoaded" : "loaded";
}

export function fakeSystem(options: FakeOptions = {}): FakeSystem {
  let gone = Number.POSITIVE_INFINITY;
  let goneKey: AgentKey = "loaded";
  const system: FakeSystem = {
    platform: options.platform ?? "darwin",
    uid: options.uid ?? 501,
    loaded: options.loaded ?? false,
    serverLoaded: false,
    tunnelLoaded: false,
    calls: [],
    clock: 0,
    now: () => system.clock,
    async sleep(ms) {
      system.clock += ms;
      await options.onSleep?.(system.clock);
    },
    run: options.run ?? (() => Promise.reject(new Error("no such program"))),
    which: options.which ?? (() => null),
    getJson: options.getJson ?? (() => Promise.resolve(null)),
    async open(url) {
      system.calls.push(`open ${url}`);
      return OK;
    },
    async launchctl(args) {
      const verb = args[0] ?? "";
      const key = agentKey(args.at(-1) ?? "");
      if (system.clock >= gone) {
        system[goneKey] = false;
        gone = Number.POSITIVE_INFINITY;
      }
      if (verb === "print") return system[key] ? OK : { code: 113, problem: "not found" };
      system.calls.push(args.join(" "));
      const failure = options.failing?.[verb];
      if (failure) return failure;
      if (verb === "bootout") {
        goneKey = key;
        gone = system.clock + (options.stopsAfter ?? 0);
      }
      if (verb === "bootstrap") {
        system[key] = true;
        options.onLoad?.(key);
      }
      if (verb === "kickstart") await options.onStart?.();
      return OK;
    },
  };
  return system;
}
