// The devices that may connect: adding, pairing, changing and removing them (SPEC 21.6). The Mac
// app and `passbook device` both call these.

import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { z } from "zod";
import {
  allowDevice,
  type Device,
  deleteDevice,
  deleteExpiredPairings,
  hasPairing,
  insertDevice,
  insertPairing,
  listDevices,
  type NewDevice,
  takePairing,
  writeLedger,
} from "../ledger/devices.ts";
import { ledgerProblem } from "../ledger/index.ts";
import { openForServing } from "../mcp/index.ts";
import type { Paths } from "../paths.ts";
import { readLedger } from "../setup/read-ledger.ts";
import type { System } from "../setup/system.ts";
import { sha256 } from "../text.ts";
import { installServer, requireInstalled, type ServerSetup } from "./install.ts";
import { publicUrl, readExposure } from "./state.ts";
import { deleteToken, makeToken, readToken } from "./token.ts";

/** What a device may be called. One line, since it is printed in a list. */
export const deviceName = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^\P{Cc}*$/u);

const PAIRING_MS = 5 * 60 * 1000;

/** The token from before there were devices, which is in the Keychain. It can only read. */
const FIRST: Device = {
  id: "first",
  name: "First token",
  mayChange: false,
  createdAt: null,
  lastSeenAt: null,
};

export interface AddedDevice {
  /** Shown once. The ledger has only its hash. */
  token: string;
  device: Device;
}

/** Every device, the first token before the others. */
export async function allDevices(paths: Paths, system: System): Promise<Device[]> {
  const devices = readLedger(paths.ledgerDb, listDevices);
  return (await readToken(system)) === null ? devices : [FIRST, ...devices];
}

export function addDevice(wanted: NewDevice, paths: Paths, now: Date): Promise<AddedDevice> {
  return change(paths, now, (db) => create(db, wanted, now));
}

/** Makes a code that adds this device, and the address that holds it, for a QR code. */
export async function startPairing(
  wanted: NewDevice,
  paths: Paths,
  now: Date,
): Promise<{ address: string; expiresAt: string }> {
  const exposure = readExposure(paths.exposeFile);
  if (exposure === null) {
    throw new Error("other devices cannot reach passbook yet. Turn on sharing first");
  }
  const code = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + PAIRING_MS).toISOString();
  await change(paths, now, (db) => insertPairing(db, wanted, sha256(code), expiresAt));
  const query = new URLSearchParams({ address: publicUrl(exposure), code });
  return { address: `passbook://pair?${query}`, expiresAt };
}

/**
 * Turns a code into a device. Null for a code that is wrong, used or expired, which are not told
 * apart. Nothing is written for such a code, so a stranger cannot keep the ledger busy.
 */
export async function finishPairing(
  code: string,
  ledgerDb: string,
  now: Date,
): Promise<AddedDevice | null> {
  const hash = sha256(code);
  const db = openForServing(ledgerDb);
  try {
    if (!hasPairing(db, hash, now.toISOString())) return null;
  } finally {
    db.close();
  }
  return writeLedger(ledgerDb, (db) => {
    const wanted = takePairing(db, hash, now.toISOString());
    deleteExpiredPairings(db, now.toISOString());
    return wanted && create(db, wanted, now);
  });
}

export async function setMayChange(
  id: string,
  mayChange: boolean,
  paths: Paths,
  now: Date,
): Promise<Device> {
  if (id === FIRST.id) {
    throw new Error("the first token can only read. Add a device to let it change things");
  }
  return change(paths, now, (db) => {
    const found = allowDevice(db, id, mayChange) && listDevices(db).find((d) => d.id === id);
    if (!found) throw unknownDevice(id);
    return found;
  });
}

/** Ends a device's access at its next request. */
export async function removeDevice(id: string, setup: ServerSetup, now: Date): Promise<void> {
  const { paths, binary, system } = setup;
  if (id !== FIRST.id) {
    await change(paths, now, (db) => {
      if (!deleteDevice(db, id)) throw unknownDevice(id);
    });
    return;
  }
  if ((await readToken(system)) === null) throw unknownDevice(id);
  // The server reads this token when it starts, so make sure that it can be started again.
  const isServing = existsSync(paths.serverAgentPlist);
  if (isServing) requireInstalled(binary, system);
  await deleteToken(system);
  if (isServing) await installServer(setup);
}

function create(db: Database, { name, mayChange }: NewDevice, now: Date): AddedDevice {
  const token = makeToken();
  const id = `dev_${randomBytes(6).toString("hex")}`;
  const device = { id, name, mayChange, createdAt: now.toISOString() };
  insertDevice(db, device, sha256(token));
  return { token, device: { ...device, lastSeenAt: null } };
}

/** Runs one change, clears out old codes, and says what to do about a ledger it cannot open. */
async function change<T>(paths: Paths, now: Date, write: (db: Database) => T): Promise<T> {
  try {
    return await writeLedger(paths.ledgerDb, (db) => {
      deleteExpiredPairings(db, now.toISOString());
      return write(db);
    });
  } catch (error) {
    const problem = ledgerProblem(error, "try again");
    throw problem === null ? error : new Error(problem, { cause: error });
  }
}

const unknownDevice = (id: string): Error =>
  new Error(`no device has the id "${id}". \`passbook device list\` shows them`);
