// `passbook expose`: decides who beyond this Mac can reach the server (SPEC 17.4).

import { existsSync } from "node:fs";
import { loadConfig } from "../config.ts";
import type { System } from "../setup/system.ts";
import { remotePort } from "./index.ts";
import { installServer, requireInstalled, type ServerSetup, uninstallServer } from "./install.ts";
import { clearExposure, type Exposure, publicUrl, readExposure, writeExposure } from "./state.ts";
import { type Device, Tailscale } from "./tailscale.ts";
import { newToken, readToken } from "./token.ts";

/** The first visit has to wait for a certificate. */
const REACH_TIMEOUT_MS = 30_000;
const REACH_POLL_MS = 1000;

export interface ExposeOptions extends ServerSetup {
  print: (line: string) => void;
}

function exposureFor(
  mode: Exposure["mode"],
  { host, login }: Device,
  ports: Pick<Exposure, "httpsPort" | "targetPort">,
): Exposure {
  if (mode === "funnel") return { mode, host, ...ports };
  if (login === null) {
    throw new Error(
      "this Mac is a tagged Tailscale device, which belongs to nobody, so passbook cannot tell " +
        "which user to let in",
    );
  }
  return { mode, host, ...ports, login };
}

export async function expose(
  mode: Exposure["mode"],
  httpsPort: number,
  options: ExposeOptions,
): Promise<void> {
  const { paths, binary, system, print } = options;
  requireInstalled(binary, system);
  if (!existsSync(paths.ledgerDb)) {
    throw new Error("there is no ledger yet. Run `passbook setup` first");
  }
  const tailscale = Tailscale.find(system);
  const exposure = exposureFor(mode, await tailscale.device(), {
    httpsPort,
    targetPort: remotePort(loadConfig(paths.configDir).serverPort),
  });
  if ((await tailscale.mapping(exposure)).mapping === "taken") {
    throw new Error(
      `Tailscale already uses HTTPS port ${httpsPort} for something else. Pick another with ` +
        "`--port 8443` or `--port 10000`",
    );
  }

  // End what is there before starting the new one, so no moment mixes their rules.
  const previous = readExposure(paths.exposeFile);
  clearExposure(paths.exposeFile);
  await installServer(options);
  if (previous) await tailscale.turnOff(previous);
  // One of ours can be left from a run that was cut short.
  await tailscale.turnOff(exposure);

  const isNewToken = mode === "funnel" && (await readToken(system)) === null;
  if (isNewToken) await newToken(system);
  try {
    writeExposure(paths.exposeFile, exposure);
    await installServer(options);
    await tailscale.turnOn(exposure);
  } catch (error) {
    clearExposure(paths.exposeFile);
    await tailscale.turnOff(exposure).catch(() => {});
    await installServer(options).catch(() => {});
    throw error;
  }

  const url = publicUrl(exposure);
  print(
    exposure.mode === "tailscale"
      ? `Your Tailscale devices can now reach passbook, signed in as ${exposure.login}`
      : "Anyone on the internet who has your token can now reach passbook",
  );
  printAddresses(url, print);
  if (mode === "funnel") {
    print("To see the token, run `passbook expose token`");
    if (!isNewToken) print("It is the same token as before");
  }
  print("Message texts are never sent there. To stop, run `passbook expose off`");
  if (!(await isReachable(url, system))) {
    print("");
    print(
      `${url} did not answer yet. A new address can take a few minutes. ` +
        `Try ${url}/healthz in a browser`,
    );
  }
}

function printAddresses(url: string, print: (line: string) => void): void {
  print(`  MCP   ${url}/mcp`);
  print(`  API   ${url}/api/v1/accounts`);
}

async function isReachable(url: string, system: System): Promise<boolean> {
  const deadline = system.now() + REACH_TIMEOUT_MS;
  for (;;) {
    const health = (await system.getJson(`${url}/healthz`)) as { ok?: boolean } | null;
    if (health?.ok === true) return true;
    if (system.now() >= deadline) return false;
    await system.sleep(REACH_POLL_MS);
  }
}

/** Ends the exposure. The server keeps running for this Mac if it is installed. */
export async function exposeOff({ paths, binary, system, print }: ExposeOptions): Promise<void> {
  const exposure = readExposure(paths.exposeFile);
  if (exposure === null) {
    // A file that cannot be read exposes nothing, but has no more use either.
    clearExposure(paths.exposeFile);
    print("Nothing is exposed");
    return;
  }
  // Close our own door first. It works even when Tailscale does not.
  clearExposure(paths.exposeFile);
  if (existsSync(paths.serverAgentPlist)) await installServer({ paths, binary, system });
  await Tailscale.find(system).turnOff(exposure);
  print("Only this Mac can reach passbook now");
}

/** Ends any exposure and removes the server's agent. Safe to repeat. */
export async function removeServer({
  paths,
  system,
  print,
}: Omit<ExposeOptions, "binary">): Promise<void> {
  const exposure = readExposure(paths.exposeFile);
  clearExposure(paths.exposeFile);
  if (await uninstallServer({ paths, system })) print("Removed the local server");
  if (exposure === null) return;
  try {
    await Tailscale.find(system).turnOff(exposure);
    print("Removed its Tailscale address");
  } catch (error) {
    print(error instanceof Error ? error.message : String(error));
  }
}

export async function exposeStatus({ paths, system, print }: ExposeOptions): Promise<void> {
  const { serverPort } = loadConfig(paths.configDir);
  const local = `http://127.0.0.1:${serverPort}`;
  const health = (await system.getJson(`${local}/healthz`)) as {
    name?: string;
    exposed?: string | null;
  } | null;
  const isRunning = health?.name === "passbook";
  print(
    isRunning
      ? `The local server is running at ${local}`
      : "The local server is not running. `passbook serve install` starts it",
  );
  const exposure = readExposure(paths.exposeFile);
  if (exposure === null) {
    print("Nothing is exposed. Only this Mac can reach it");
    return;
  }
  print(
    exposure.mode === "tailscale"
      ? `Exposed to the Tailscale devices of ${exposure.login}`
      : "Exposed to anyone on the internet who has the token",
  );
  printAddresses(publicUrl(exposure), print);
  if (isRunning && health.exposed !== exposure.mode) {
    print(`But the server is not answering there. See ${paths.serverLog}`);
  }
}

export async function showToken(isNew: boolean, options: ExposeOptions): Promise<void> {
  const { paths, system, print } = options;
  if (isNew) {
    print(await newToken(system));
    // The server reads the token when it starts.
    if (existsSync(paths.serverAgentPlist)) await installServer(options);
    return;
  }
  const token = await readToken(system);
  if (token === null) {
    throw new Error("there is no token yet. `passbook expose funnel` makes one");
  }
  print(token);
}
