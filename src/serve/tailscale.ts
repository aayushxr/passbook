// Drives the Tailscale command line. passbook adds and removes one mapping, from an HTTPS
// port to its own remote listener, and leaves every other mapping alone.

import { existsSync } from "node:fs";
import { z } from "zod";
import type { CommandOutput, System } from "../setup/system.ts";
import { type Exposure, publicHost } from "./state.ts";

const APP = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
/** Funnel accepts no others. */
export const HTTPS_PORTS = [443, 8443, 10000];
/** Without HTTPS or Funnel turned on, the command waits for the user to visit a page. */
const TIMEOUT_MS = 30_000;

const statusSchema = z.object({
  BackendState: z.string(),
  Self: z.object({
    DNSName: z.string(),
    UserID: z.number(),
    Tags: z.array(z.string()).nullish(),
  }),
  User: z.record(z.string(), z.object({ LoginName: z.string() })).nullish(),
});

const serveSchema = z.object({
  TCP: z.record(z.string(), z.unknown()).nullish(),
  Web: z
    .record(
      z.string(),
      z.object({ Handlers: z.record(z.string(), z.object({ Proxy: z.string().optional() })) }),
    )
    .nullish(),
  AllowFunnel: z.record(z.string(), z.boolean()).nullish(),
});

export interface Device {
  /** Its name on the tailnet, such as `mac.example.ts.net`. */
  host: string;
  /** The login of the person it belongs to, or null for a tagged device. */
  login: string | null;
}

const targetOf = ({ targetPort }: Exposure): string => `http://127.0.0.1:${targetPort}`;

export type Mapping = "free" | "ours" | "taken";

export class Tailscale {
  private constructor(
    private readonly system: System,
    private readonly program: string,
  ) {}

  static find(system: System): Tailscale {
    const program = system.which("tailscale") ?? (existsSync(APP) ? APP : null);
    if (program === null) {
      throw new Error("Tailscale is not installed. Get it from https://tailscale.com/download");
    }
    return new Tailscale(system, program);
  }

  private run(args: string[]): Promise<CommandOutput> {
    return this.system.run([this.program, ...args], { timeoutMs: TIMEOUT_MS });
  }

  private async read<T>(args: string[], schema: z.ZodType<T>): Promise<T> {
    const { code, stdout, problem } = await this.run(args);
    if (code !== 0) throw new Error(`tailscale ${args[0]} failed: ${problem || `exit ${code}`}`);
    try {
      return schema.parse(JSON.parse(stdout));
    } catch (error) {
      throw new Error(`tailscale ${args.join(" ")} printed something passbook cannot read`, {
        cause: error,
      });
    }
  }

  async device(): Promise<Device> {
    const status = await this.read(["status", "--json"], statusSchema);
    if (status.BackendState !== "Running") {
      throw new Error("Tailscale is not connected. Open it, sign in, then try again");
    }
    const { DNSName, UserID, Tags } = status.Self;
    if (DNSName === "") throw new Error("turn on MagicDNS for your tailnet, then try again");
    const login = Tags?.length ? null : (status.User?.[String(UserID)]?.LoginName ?? null);
    return { host: DNSName.replace(/\.$/, "").toLowerCase(), login };
  }

  /** Whose the HTTPS port is, and whether it is open to the internet. */
  async mapping(exposure: Exposure): Promise<{ mapping: Mapping; isPublic: boolean }> {
    const serve = await this.read(["serve", "status", "--json"], serveSchema);
    const key = `${exposure.host}:${exposure.httpsPort}`;
    const isPublic = serve.AllowFunnel?.[key] === true;
    const handlers = Object.entries(serve.Web?.[key]?.Handlers ?? {});
    const [only] = handlers;
    if (handlers.length === 1 && only?.[0] === "/" && only[1].Proxy === targetOf(exposure)) {
      return { mapping: "ours", isPublic };
    }
    const isFree = handlers.length === 0 && serve.TCP?.[String(exposure.httpsPort)] === undefined;
    return { mapping: isFree ? "free" : "taken", isPublic };
  }

  /** Adds the mapping, then checks that it is what was asked for. */
  async turnOn(exposure: Exposure): Promise<void> {
    const verb = exposure.mode === "funnel" ? "funnel" : "serve";
    const result = await this.run([
      verb,
      "--bg",
      `--https=${exposure.httpsPort}`,
      targetOf(exposure),
    ]);
    if (result.code !== 0) {
      // It prints the page to visit when HTTPS or Funnel is off for the tailnet.
      const page = /https:\/\/login\.tailscale\.com\/\S+/.exec(
        `${result.stdout} ${result.problem}`,
      )?.[0];
      throw new Error(
        page
          ? `Tailscale needs you to turn on ${verb} for this Mac at ${page}, then try again`
          : `tailscale ${verb} failed: ${result.problem || `exit ${result.code}`}`,
      );
    }
    const { mapping, isPublic } = await this.mapping(exposure);
    if (mapping !== "ours" || isPublic !== (exposure.mode === "funnel")) {
      throw new Error(`tailscale ${verb} did not set up https://${publicHost(exposure)} as asked`);
    }
  }

  /** Removes the mapping if it is still ours. */
  async turnOff(exposure: Exposure): Promise<void> {
    if ((await this.mapping(exposure)).mapping !== "ours") return;
    const verb = exposure.mode === "funnel" ? "funnel" : "serve";
    const result = await this.run([verb, `--https=${exposure.httpsPort}`, "off"]);
    if (result.code !== 0 || (await this.mapping(exposure)).mapping === "ours") {
      throw new Error(
        `Tailscale still forwards ${publicHost(exposure)}: ` +
          `${result.problem || `exit ${result.code}`}. Nothing answers there any more. To remove ` +
          `it, run \`tailscale ${verb} --https=${exposure.httpsPort} off\``,
      );
    }
  }
}
