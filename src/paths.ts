// Where passbook keeps things (SPEC section 3). This file and cli.ts are the only places
// that read environment variables.

import { homedir } from "node:os";
import { join } from "node:path";

export interface Paths {
  messagesDb: string;
  dataDir: string;
  ledgerDb: string;
  configDir: string;
  configFile: string;
  logDir: string;
  collectLog: string;
  launchAgentPlist: string;
  serverLog: string;
  serverAgentPlist: string;
  /** What `passbook expose` set up. */
  exposeFile: string;
  tunnelAgentPlist: string;
  tunnelLog: string;
  /** cloudflared's config for passbook's own tunnel. */
  tunnelConfig: string;
  /** What lets cloudflared run that tunnel. A secret. */
  tunnelCredentials: string;
  /** Exists once cloudflared has connected. */
  tunnelPid: string;
}

export const LAUNCH_AGENT_LABEL = "io.github.aayushxr.passbook.collect";
export const SERVER_AGENT_LABEL = "io.github.aayushxr.passbook.serve";
export const TUNNEL_AGENT_LABEL = "io.github.aayushxr.passbook.tunnel";
export const CODE_SIGN_IDENTIFIER = "io.github.aayushxr.passbook";
/** The Mac app's. */
export const APP_BUNDLE_ID = "io.github.aayushxr.passbook.app";

export function resolvePaths(env: Record<string, string | undefined> = process.env): Paths {
  // Bun reads HOME once, so a test or the demo that names another home has to be heard here.
  const home = env.HOME || homedir();
  const dataDir = env.PASSBOOK_DATA_DIR ?? join(home, "Library", "Application Support", "passbook");
  const configDir = env.PASSBOOK_CONFIG_DIR ?? join(home, ".config", "passbook");
  const logDir = join(home, "Library", "Logs", "passbook");
  return {
    messagesDb: env.PASSBOOK_MESSAGES_DB ?? join(home, "Library", "Messages", "chat.db"),
    dataDir,
    ledgerDb: join(dataDir, "ledger.db"),
    configDir,
    configFile: join(configDir, "config.toml"),
    logDir,
    collectLog: join(logDir, "collect.log"),
    launchAgentPlist: join(home, "Library", "LaunchAgents", `${LAUNCH_AGENT_LABEL}.plist`),
    serverLog: join(logDir, "serve.log"),
    serverAgentPlist: join(home, "Library", "LaunchAgents", `${SERVER_AGENT_LABEL}.plist`),
    exposeFile: join(dataDir, "expose.json"),
    tunnelAgentPlist: join(home, "Library", "LaunchAgents", `${TUNNEL_AGENT_LABEL}.plist`),
    tunnelLog: join(logDir, "tunnel.log"),
    tunnelConfig: join(dataDir, "cloudflared.yml"),
    tunnelCredentials: join(dataDir, "cloudflared-credentials.json"),
    tunnelPid: join(dataDir, "cloudflared.pid"),
  };
}
