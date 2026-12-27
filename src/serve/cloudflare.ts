// Drives cloudflared, which carries requests for the user's own host name from Cloudflare
// to the remote listener. passbook makes one tunnel for itself, with its own files, and
// never reads or changes the user's other tunnels or `~/.cloudflared/config.yml`.

import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { z } from "zod";
import type { Paths } from "../paths.ts";
import { loadAgent, TUNNEL, tunnelPlist, unloadAgent, writePlist } from "../setup/agent.ts";
import type { CommandOutput, System } from "../setup/system.ts";
import { type Exposure, targetOf } from "./state.ts";

const PROGRAMS = ["/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared"];
const COMMAND_TIMEOUT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 30_000;
const CONNECT_POLL_MS = 250;

class NotSignedInError extends Error {
  override name = "NotSignedInError";
  constructor() {
    super(
      "cloudflared is not signed in. Run `cloudflared tunnel login`, choose the domain you " +
        "want to use, then try again",
    );
  }
}

/** What `cloudflared tunnel create` writes. The file as a whole can run the tunnel. */
const credentialsSchema = z.object({ TunnelID: z.uuid() });

/** The host name in lower case. Throws when it is not one a tunnel could have. */
export function parseHostname(text: string): string {
  const host = text.toLowerCase();
  const label = "[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?";
  if (host.length > 253 || !new RegExp(`^(${label}\\.)+[a-z][a-z0-9-]*[a-z0-9]$`).test(host)) {
    throw new Error("give a host name on your own domain, like passbook.example.com");
  }
  return host;
}

export class Cloudflare {
  private constructor(
    private readonly system: System,
    private readonly paths: Paths,
    private readonly program: string,
  ) {}

  static find(system: System, paths: Paths): Cloudflare {
    const program =
      system.which("cloudflared") ?? PROGRAMS.find((path) => existsSync(path)) ?? null;
    if (program === null) {
      throw new Error("cloudflared is not installed. Run `brew install cloudflared`");
    }
    return new Cloudflare(system, paths, program);
  }

  private async run(action: string, args: string[]): Promise<CommandOutput> {
    const result = await this.system.run([this.program, "tunnel", ...args], {
      timeoutMs: COMMAND_TIMEOUT_MS,
    });
    if (result.code === 0) return result;
    if (/origin cert/i.test(result.problem)) {
      throw new NotSignedInError();
    }
    throw new Error(`could not ${action}: ${result.problem || `cloudflared exit ${result.code}`}`);
  }

  /**
   * Makes the tunnel, unless there is one, and points the host name at it. Changes nothing
   * that is exposed, so it can run before the old exposure ends.
   */
  async prepare(exposure: Exposure): Promise<void> {
    const { tunnelCredentials } = this.paths;
    if (this.tunnelId() === null) {
      // cloudflared does not write over a file.
      rmSync(tunnelCredentials, { force: true });
      mkdirSync(this.paths.dataDir, { recursive: true, mode: 0o700 });
      const name = `passbook-${randomBytes(4).toString("hex")}`;
      await this.run("make the tunnel", ["create", "--credentials-file", tunnelCredentials, name]);
      chmodSync(tunnelCredentials, 0o600);
    }
    const id = this.tunnelId();
    if (id === null) throw new Error("cloudflared made a tunnel passbook cannot read");

    try {
      await this.route(id, exposure.host);
    } catch (error) {
      // The name led to this tunnel before, and the user may have deleted the certificate.
      if (!(error instanceof NotSignedInError) || this.lastHost() !== exposure.host) throw error;
    }
  }

  private async route(id: string, host: string): Promise<void> {
    const args = ["route", "dns", id, host];
    const { problem, stdout } = await this.run("point the host name at the tunnel", args);
    const said = `${stdout} ${problem}`;
    const routed =
      /Added CNAME (\S+)/.exec(said)?.[1] ?? /(\S+) is already configured/.exec(said)?.[1];
    if (routed?.toLowerCase() === host) return;
    // Signed in to another domain, cloudflared takes the whole name for a subdomain of it.
    throw new Error(
      routed
        ? `cloudflared is signed in to another domain, so it made ${routed} instead. Delete that ` +
            "DNS record in Cloudflare, move ~/.cloudflared/cert.pem away, run " +
            "`cloudflared tunnel login` and choose the right domain, then try again"
        : `cloudflared did not say that ${host} now leads to the tunnel`,
    );
  }

  private tunnelId(): string | null {
    return readJson(this.paths.tunnelCredentials, credentialsSchema)?.TunnelID ?? null;
  }

  /** The host name that last led to the tunnel. The config is written only after that. */
  private lastHost(): string | null {
    const schema = z.object({
      tunnel: z.literal(this.tunnelId() ?? ""),
      ingress: z.array(z.object({ hostname: z.string().optional() })),
    });
    return readJson(this.paths.tunnelConfig, schema)?.ingress[0]?.hostname ?? null;
  }

  /** Runs the tunnel in the background, and waits until it is connected. */
  async turnOn(exposure: Exposure): Promise<void> {
    const { paths, system } = this;
    const config = {
      tunnel: this.tunnelId(),
      "credentials-file": paths.tunnelCredentials,
      ingress: [
        { hostname: exposure.host, service: targetOf(exposure) },
        { service: "http_status:404" },
      ],
    };
    // JSON is YAML too, and needs no quoting rules of our own.
    writeFileSync(paths.tunnelConfig, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    mkdirSync(paths.logDir, { recursive: true, mode: 0o700 });
    writePlist(paths.tunnelAgentPlist, tunnelPlist(this.program, paths));
    await unloadAgent(system, TUNNEL);
    // cloudflared writes this file once it is connected, and leaves it when it stops.
    rmSync(paths.tunnelPid, { force: true });
    await loadAgent(system, paths.tunnelAgentPlist, TUNNEL);
    const deadline = system.now() + CONNECT_TIMEOUT_MS;
    while (!existsSync(paths.tunnelPid)) {
      if (system.now() >= deadline) {
        throw new Error(
          "cloudflared did not connect to Cloudflare. To see why, run " +
            `\`cloudflared tunnel --config '${paths.tunnelConfig}' run\`. If the tunnel was ` +
            `deleted, delete '${paths.tunnelCredentials}' and try again`,
        );
      }
      await system.sleep(CONNECT_POLL_MS);
    }
  }

  /** Stops the tunnel. The DNS record stays, and leads nowhere. */
  static async turnOff(system: System, paths: Paths): Promise<void> {
    await unloadAgent(system, TUNNEL);
    rmSync(paths.tunnelAgentPlist, { force: true });
    rmSync(paths.tunnelPid, { force: true });
  }
}

/** Whether `cloudflared tunnel login` left its certificate, which rules the whole account. */
export function hasAccountCertificate(home = homedir()): boolean {
  return existsSync(`${home}/.cloudflared/cert.pem`);
}

function readJson<T>(path: string, schema: z.ZodType<T>): T | null {
  try {
    return schema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return null;
  }
}
