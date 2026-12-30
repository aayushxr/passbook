// `POST /api/v1/pair`: a new device trades the code it scanned for a token (SPEC 21.6). Anyone
// can call this, so it reads little and says little.

import { z } from "zod";
import { LedgerBusyError } from "../ledger/devices.ts";
import { finishPairing } from "./devices.ts";

export const PAIR_ROUTE = "/api/v1/pair";

const MAX_PAIR_BYTES = 1024;
const pairInput = z.strictObject({ code: z.string() });

export interface PairAnswer {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

/** Throws only for a ledger that cannot be read. */
export async function answerPair(request: Request, ledgerDb: string): Promise<PairAnswer> {
  if (request.method !== "POST") {
    return { status: 405, body: { error: "pairing is a POST" }, headers: { allow: "POST" } };
  }
  const code = await readCode(request);
  if (code === null) {
    return { status: 400, body: { error: 'the body must be {"code": "<code>"}' } };
  }
  try {
    const added = await finishPairing(code, ledgerDb, new Date());
    if (added === null) {
      return {
        status: 401,
        body: { error: "this code does not work. Make a new one on the Mac" },
        headers: { "www-authenticate": "Bearer" },
      };
    }
    const { id, name, mayChange } = added.device;
    return {
      status: 200,
      body: { token: added.token, device: { id, name, may_change: mayChange } },
    };
  } catch (error) {
    if (!(error instanceof LedgerBusyError)) throw error;
    return { status: 503, body: { error: "passbook is busy. Try again in a moment" } };
  }
}

/** Null for a body that is too long or not what was asked for. */
async function readCode(request: Request): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of request.body ?? []) {
      size += chunk.byteLength;
      // Leaving the loop drops the rest of the body.
      if (size > MAX_PAIR_BYTES) return null;
      chunks.push(chunk);
    }
    return pairInput.parse(JSON.parse(Buffer.concat(chunks).toString("utf8"))).code;
  } catch {
    return null;
  }
}
