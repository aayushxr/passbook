// The tokens that callers send. Each device has its own (SPEC 21.6). The one from before that is
// kept in the login Keychain, through macOS's own `security` command.

import { randomBytes } from "node:crypto";
import { CODE_SIGN_IDENTIFIER } from "../paths.ts";
import type { System } from "../setup/system.ts";

const SECURITY = "/usr/bin/security";
const ITEM = ["-s", CODE_SIGN_IDENTIFIER, "-a", "remote-token"];

export async function readToken(system: System): Promise<string | null> {
  const found = await system.run([SECURITY, "find-generic-password", ...ITEM, "-w"]);
  const token = found.stdout.trim();
  return found.code === 0 && token !== "" ? token : null;
}

export const makeToken = (): string => `pb_${randomBytes(32).toString("base64url")}`;

/** Makes a token and stores it in the Keychain in place of the one there. */
export async function newToken(system: System): Promise<string> {
  const token = makeToken();
  // Sent on stdin, because any user of the Mac can list a command's arguments.
  const command = ["add-generic-password", "-U", ...ITEM, "-w", token].join(" ");
  const stored = await system.run([SECURITY, "-i"], { stdin: `${command}\n` });
  if (stored.code !== 0 || (await readToken(system)) !== token) {
    throw new Error("could not store the token in the login Keychain. Is it unlocked?");
  }
  return token;
}

export async function deleteToken(system: System): Promise<void> {
  const deleted = await system.run([SECURITY, "delete-generic-password", ...ITEM]);
  if (deleted.code !== 0) {
    throw new Error("could not remove the token from the login Keychain. Is it unlocked?");
  }
}
