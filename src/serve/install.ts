// The launchd agent that keeps `passbook serve` running (SPEC 17.1).

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { loadConfig } from "../config.ts";
import type { Paths } from "../paths.ts";
import { loadAgent, SERVER, serverPlist, unloadAgent, writePlist } from "../setup/agent.ts";
import type { System } from "../setup/system.ts";
import { type Exposure, readExposure } from "./state.ts";

const START_TIMEOUT_MS = 20_000;
const START_POLL_MS = 250;

export interface ServerSetup {
  paths: Paths;
  /** The compiled passbook, or null when this process runs from source. */
  binary: string | null;
  system: System;
}

export function requireInstalled(binary: string | null, system: System): string {
  if (system.platform !== "darwin") throw new Error("the background server works only on macOS");
  if (system.uid === 0) throw new Error("run this as yourself, not as root");
  if (binary === null) {
    throw new Error(
      "the background server needs the compiled passbook. Run `bun run build`, then use " +
        "`dist/passbook`",
    );
  }
  return binary;
}

/** Installs or replaces the server's agent, and waits until it answers. Returns its port. */
export async function installServer({ paths, binary, system }: ServerSetup): Promise<number> {
  const program = requireInstalled(binary, system);
  const { serverPort } = loadConfig(paths.configDir);
  mkdirSync(paths.logDir, { recursive: true, mode: 0o700 });
  writePlist(paths.serverAgentPlist, serverPlist(program, paths));
  await unloadAgent(system, SERVER);
  await loadAgent(system, paths.serverAgentPlist, SERVER);

  const wanted = readExposure(paths.exposeFile)?.mode ?? null;
  const deadline = system.now() + START_TIMEOUT_MS;
  for (;;) {
    const health = (await system.getJson(`http://127.0.0.1:${serverPort}/healthz`)) as {
      name?: string;
      exposed?: Exposure["mode"] | null;
    } | null;
    if (health?.name === "passbook" && health.exposed === wanted) return serverPort;
    if (system.now() >= deadline) break;
    await system.sleep(START_POLL_MS);
  }
  throw new Error(
    `the local server did not start on port ${serverPort} within ${START_TIMEOUT_MS / 1000} ` +
      `seconds. See ${paths.serverLog}`,
  );
}

/** Returns false when there was no agent. */
export async function uninstallServer({
  paths,
  system,
}: Omit<ServerSetup, "binary">): Promise<boolean> {
  const wasLoaded = await unloadAgent(system, SERVER);
  const hadPlist = existsSync(paths.serverAgentPlist);
  rmSync(paths.serverAgentPlist, { force: true });
  return wasLoaded || hadPlist;
}
