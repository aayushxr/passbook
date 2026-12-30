// Who may talk to each listener (SPEC 17.2, 21.6). Every request passes here first.

import {
  type Device,
  deleteExpiredPairings,
  deviceByToken,
  markSeen,
  sameHash,
  writeLedgerNow,
} from "../ledger/devices.ts";
import { openForServing } from "../mcp/index.ts";
import { sha256 } from "../text.ts";
import { type Exposure, needsToken, publicHost, publicUrl } from "./state.ts";

export type Policy =
  | { kind: "local"; port: number }
  /** `token` is the first token, from the Keychain. Those of devices are in the ledger. */
  | { kind: "remote"; exposure: Exposure; token: string | null };

const SEEN_EVERY_MS = 60 * 60 * 1000;

export interface Caller {
  /** Whether this caller may change what the user says (SPEC 21.5). */
  mayChange: boolean;
}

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

/**
 * Whether what brought the request here vouches for it, before any token. For a public address
 * nothing does. Assumes `checkAddress` passed.
 */
export function checkOrigin(request: Request, policy: Policy): Refusal | null {
  if (policy.kind === "remote" && needsToken(policy.exposure)) return null;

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

/**
 * Who is calling, or why they may not. Assumes `checkOrigin` passed. The devices are read from
 * the ledger each time, so one that was removed is out at its next request. Throws when a token
 * has to be looked up and the ledger cannot be read.
 */
export function checkCaller(request: Request, policy: Policy, ledgerDb: string): Caller | Refusal {
  // Any program on this Mac can reach the local listener, so nobody there may change anything.
  if (policy.kind === "local") return { mayChange: false };
  const sent = request.headers.get("authorization");
  if (sent === null && !needsToken(policy.exposure)) return { mayChange: false };

  const token = /^Bearer +(\S+)$/i.exec(sent ?? "")?.[1];
  if (token !== undefined) {
    const hash = sha256(token);
    if (policy.token !== null && sameHash(hash, sha256(policy.token))) return { mayChange: false };
    const device = findDevice(hash, ledgerDb);
    if (device) return { mayChange: device.mayChange };
  }
  return { status: 401, error: "send the passbook token as `Authorization: Bearer <token>`" };
}

function findDevice(tokenHash: string, ledgerDb: string): Device | null {
  const db = openForServing(ledgerDb);
  let device: Device | null;
  try {
    device = deviceByToken(db, tokenHash);
  } finally {
    db.close();
  }
  if (device) noteSeen(device, ledgerDb, new Date());
  return device;
}

/** Records the visit at most once an hour. When the ledger is busy the next request does it. */
function noteSeen({ id, lastSeenAt }: Device, ledgerDb: string, now: Date): void {
  if (lastSeenAt !== null && now.getTime() - Date.parse(lastSeenAt) < SEEN_EVERY_MS) return;
  try {
    writeLedgerNow(ledgerDb, (db) => {
      markSeen(db, id, now.toISOString());
      deleteExpiredPairings(db, now.toISOString());
    });
  } catch {
    // Knowing when a device was last here is not worth failing its request.
  }
}
