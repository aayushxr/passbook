// `passbook expose`: decides who beyond this Mac can reach the server (SPEC 17.4).

import { existsSync } from "node:fs";
import { loadConfig } from "../config.ts";
import type { System } from "../setup/system.ts";
import { Cloudflare, hasAccountCertificate } from "./cloudflare.ts";
import { remotePort } from "./index.ts";
import { installServer, requireInstalled, type ServerSetup, uninstallServer } from "./install.ts";
import {
  clearExposure,
  type Exposure,
  needsToken,
  publicUrl,
  readExposure,
  writeExposure,
} from "./state.ts";
import { Tailscale } from "./tailscale.ts";
import { newToken, readToken } from "./token.ts";

/** The first visit has to wait for a certificate. */
const REACH_TIMEOUT_MS = 30_000;
const REACH_POLL_MS = 1000;

export interface ExposeOptions extends ServerSetup {
  print: (line: string) => void;
}

/** What the user asked for on the command line. */
export type Request =
  { mode: "tailscale" | "funnel"; httpsPort: number } | { mode: "cloudflare"; host: string };

interface Plan {
  exposure: Exposure;
  turnOn(): Promise<void>;
}

/** Works out the new exposure and does what can be done before the old one ends. */
async function plan(request: Request, { paths, system }: ExposeOptions): Promise<Plan> {
  const targetPort = remotePort(loadConfig(paths.configDir).serverPort);
  if (request.mode === "cloudflare") {
    const cloudflare = Cloudflare.find(system, paths);
    const exposure: Exposure = { ...request, httpsPort: 443, targetPort };
    await cloudflare.prepare(exposure);
    return { exposure, turnOn: () => cloudflare.turnOn(exposure) };
  }

  const { mode, httpsPort } = request;
  const tailscale = Tailscale.find(system);
  const { host, login } = await tailscale.device();
  let exposure: Exposure;
  if (mode === "funnel") {
    exposure = { mode, host, httpsPort, targetPort };
  } else if (login !== null) {
    exposure = { mode, host, httpsPort, targetPort, login };
  } else {
    throw new Error(
      "this Mac is a tagged Tailscale device, which belongs to nobody, so passbook cannot tell " +
        "which user to let in",
    );
  }
  if ((await tailscale.mapping(exposure)).mapping === "taken") {
    throw new Error(
      `Tailscale already uses HTTPS port ${httpsPort} for something else. Pick another with ` +
        "`--port 8443` or `--port 10000`",
    );
  }
  return { exposure, turnOn: () => tailscale.turnOn(exposure) };
}

async function turnOff(
  exposure: Exposure,
  { paths, system }: Pick<ExposeOptions, "paths" | "system">,
): Promise<void> {
  if (exposure.mode === "cloudflare") await Cloudflare.turnOff(system, paths);
  else await Tailscale.find(system).turnOff(exposure);
}

/** Returns whether the address answered. A new one can take a few minutes. */
export async function expose(request: Request, options: ExposeOptions): Promise<boolean> {
  const { paths, binary, system, print } = options;
  requireInstalled(binary, system);
  if (!existsSync(paths.ledgerDb)) {
    throw new Error("there is no ledger yet. Run `passbook setup` first");
  }
  const { exposure, turnOn } = await plan(request, options);

  // End what is there before starting the new one, so no moment mixes their rules.
  const previous = readExposure(paths.exposeFile);
  clearExposure(paths.exposeFile);
  await installServer(options);
  if (previous) await turnOff(previous, options);
  // One of ours can be left from a run that was cut short.
  await turnOff(exposure, options);

  const isNewToken = needsToken(exposure) && (await readToken(system)) === null;
  if (isNewToken) await newToken(system);
  try {
    writeExposure(paths.exposeFile, exposure);
    await installServer(options);
    await turnOn();
  } catch (error) {
    clearExposure(paths.exposeFile);
    await turnOff(exposure, options).catch(() => {});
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
  if (needsToken(exposure)) {
    print("To see the token, run `passbook expose token`");
    if (!isNewToken) print("It is the same token as before");
  }
  print("Message texts are never sent there. To stop, run `passbook expose off`");
  if (exposure.mode === "cloudflare" && hasAccountCertificate()) {
    print("");
    print(
      "`cloudflared tunnel login` left ~/.cloudflared/cert.pem, which can manage every tunnel in " +
        "your Cloudflare account. passbook needs it again only to use another host name, so you " +
        "can delete it if nothing else uses it",
    );
  }
  const reachable = await isReachable(url, system);
  if (!reachable) {
    print("");
    print(
      `${url} did not answer yet. A new address can take a few minutes. ` +
        `Try ${url}/healthz in a browser`,
    );
  }
  return reachable;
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
export async function exposeOff(options: ExposeOptions): Promise<void> {
  const { paths, print } = options;
  const exposure = readExposure(paths.exposeFile);
  if (exposure === null) {
    // A file that cannot be read exposes nothing, but has no more use either.
    clearExposure(paths.exposeFile);
    print("Nothing is exposed");
    return;
  }
  // Close our own door first. It works even when the tunnel's program does not.
  clearExposure(paths.exposeFile);
  if (existsSync(paths.serverAgentPlist)) await installServer(options);
  await turnOff(exposure, options);
  if (exposure.mode === "cloudflare") print(leftAtCloudflare(exposure));
  print("Only this Mac can reach passbook now");
}

const leftAtCloudflare = ({ host }: Exposure): string =>
  `Stopped the tunnel. The DNS record of ${host} is still in Cloudflare and leads nowhere. ` +
  "Delete it there, with the tunnel, if you will not use it again";

/** Ends any exposure and removes the server's agent. Safe to repeat. */
export async function removeServer(options: Omit<ExposeOptions, "binary">): Promise<void> {
  const { paths, system, print } = options;
  const exposure = readExposure(paths.exposeFile);
  clearExposure(paths.exposeFile);
  if (await uninstallServer({ paths, system })) print("Removed the local server");
  if (exposure === null) return;
  try {
    await turnOff(exposure, options);
    print(
      exposure.mode === "cloudflare" ? leftAtCloudflare(exposure) : "Removed its Tailscale address",
    );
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
    throw new Error(
      "there is no token yet. `passbook expose funnel` and `passbook expose cloudflare` make one",
    );
  }
  print(token);
}
