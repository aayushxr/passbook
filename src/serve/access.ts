// Who may talk to each listener (SPEC 17.2). Every request passes here first.

import { createHash, timingSafeEqual } from "node:crypto";
import { type Exposure, needsToken, publicHost, publicUrl } from "./state.ts";

export type Policy =
  | { kind: "local"; port: number }
  /** `token` is null only for Tailscale, where the network says who is calling. */
  | { kind: "remote"; exposure: Exposure; token: string | null };

export interface Refusal {
  status: 401 | 403;
  error: string;
}

/**
 * Whether the request came in by the address this listener is for. A web page can point
 * its own host name at 127.0.0.1 and have the browser call this server, but it cannot
 * change the Host header the browser sends.
 */
export function checkAddress(request: Request, policy: Policy): Refusal | null {
  const hosts =
    policy.kind === "local"
      ? [`127.0.0.1:${policy.port}`, `localhost:${policy.port}`]
      : [publicHost(policy.exposure).toLowerCase()];
  const host = request.headers.get("host")?.toLowerCase();
  if (host === undefined || !hosts.includes(host)) {
    return { status: 403, error: "this server does not answer to that host name" };
  }
  return null;
}

/** Whether the caller may read the ledger. Assumes `checkAddress` passed. */
export function checkCaller(request: Request, policy: Policy): Refusal | null {
  if (policy.kind === "remote" && needsToken(policy.exposure)) {
    return hasToken(request, policy.token)
      ? null
      : { status: 401, error: "send the passbook token as `Authorization: Bearer <token>`" };
  }

  // Without a token the browser itself could vouch for a web page, so turn pages away.
  const origin = request.headers.get("origin");
  const own =
    policy.kind === "local"
      ? [`http://127.0.0.1:${policy.port}`, `http://localhost:${policy.port}`]
      : [publicUrl(policy.exposure)];
  if (origin !== null && !own.includes(origin)) {
    return { status: 403, error: "web pages may not call this server" };
  }

  if (policy.kind === "remote" && policy.exposure.mode === "tailscale") {
    // Tailscale Serve sets this header itself and drops one the caller sent. Funnel never
    // sets it, so a mapping that was made public by mistake lets nobody in.
    const login = request.headers.get("tailscale-user-login")?.toLowerCase();
    if (login !== policy.exposure.login.toLowerCase()) {
      return { status: 403, error: "this Tailscale user may not read this ledger" };
    }
  }
  return null;
}

function hasToken(request: Request, token: string | null): boolean {
  if (token === null) return false;
  const sent = /^Bearer +(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  return sent !== undefined && timingSafeEqual(sha256(sent), sha256(token));
}

const sha256 = (text: string): Buffer => createHash("sha256").update(text).digest();
