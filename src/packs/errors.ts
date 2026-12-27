/** A pack file that cannot be used. The message names the pack, the template and the problem. */
export class PackError extends Error {
  override name = "PackError";
}
