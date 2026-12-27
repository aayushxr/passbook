// What `passbook expose` set up, kept in the data directory. The server reads it when it
// starts. With no file, or one it cannot make sense of, nothing is exposed.

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { z } from "zod";

const common = {
  host: z.string().min(1),
  httpsPort: z.number().int(),
  /**
   * The port on this Mac that the tunnel forwards to. Kept here, so that a new port in the
   * config cannot leave the tunnel leading to some other program.
   */
  targetPort: z.number().int(),
};

const exposureSchema = z.discriminatedUnion("mode", [
  z.strictObject({
    /** Reachable by one person's devices on their Tailscale network. */
    mode: z.literal("tailscale"),
    ...common,
    /** The Tailscale login that may connect. */
    login: z.string().min(1),
  }),
  z.strictObject({
    /** Reachable by anyone on the internet who has the token. */
    mode: z.literal("funnel"),
    ...common,
  }),
  z.strictObject({
    /** The same, at the user's own host name. */
    mode: z.literal("cloudflare"),
    ...common,
  }),
]);

export type Exposure = z.infer<typeof exposureSchema>;

export function readExposure(path: string): Exposure | null {
  try {
    return exposureSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return null;
  }
}

export function writeExposure(path: string, exposure: Exposure): void {
  writeFileSync(path, `${JSON.stringify(exposure, null, 2)}\n`, { mode: 0o600 });
}

export function clearExposure(path: string): void {
  rmSync(path, { force: true });
}

/** Whether callers show a token. If not, Tailscale says who they are. */
export function needsToken({ mode }: Exposure): boolean {
  return mode !== "tailscale";
}

/** Where a tunnel forwards to. */
export const targetOf = ({ targetPort }: Exposure): string => `http://127.0.0.1:${targetPort}`;

/** The Host header of a request to the exposed address. */
export function publicHost({ host, httpsPort }: Exposure): string {
  return httpsPort === 443 ? host : `${host}:${httpsPort}`;
}

export function publicUrl(exposure: Exposure): string {
  return `https://${publicHost(exposure)}`;
}
