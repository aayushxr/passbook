// `passbook device`: who may connect from beyond this Mac (SPEC 21.6).

import { loadConfig } from "../config.ts";
import { resolvePaths } from "../paths.ts";
import { addDevice, allDevices, deviceName, removeDevice } from "../serve/devices.ts";
import type { ExposeOptions } from "../serve/expose.ts";
import { compiledBinary, realSystem } from "../setup/system.ts";
import { localTimeOrNull } from "../time.ts";

const USAGE = "usage: passbook device add <name> [--allow-changes] | list | remove <id>";

const installed = (): ExposeOptions => ({
  paths: resolvePaths(),
  binary: compiledBinary(),
  system: realSystem,
  print: (line) => void process.stdout.write(`${line}\n`),
});

export async function run(args: string[], options = installed()): Promise<number> {
  const [action, ...rest] = args;
  const { paths, system, print } = options;
  if (action === "list" && rest.length === 0) {
    const { timezone } = loadConfig(paths.configDir);
    const devices = await allDevices(paths, system);
    if (devices.length === 0) print("No devices yet");
    for (const { id, name, mayChange, lastSeenAt } of devices) {
      const seen = localTimeOrNull(lastSeenAt, timezone);
      print(`${id}  ${name}  ${mayChange ? "can make changes" : "only reads"}  ${seen ?? "-"}`);
    }
    return 0;
  }
  if (action === "remove" && rest.length === 1 && rest[0]) {
    await removeDevice(rest[0], options, new Date());
    print("Removed. Its token no longer works");
    return 0;
  }
  const names = rest.filter((arg) => arg !== "--allow-changes");
  if (action === "add" && names.length === 1 && !names[0]?.startsWith("-")) {
    const name = deviceName.safeParse(names[0]);
    if (!name.success) throw new Error("a device's name is one line of 1 to 60 characters");
    const wanted = { name: name.data, mayChange: names.length < rest.length };
    const { token, device } = await addDevice(wanted, paths, new Date());
    print(`Added ${device.name} as ${device.id}. This is its token, which is not shown again:`);
    print(token);
    return 0;
  }
  throw new Error(USAGE);
}
