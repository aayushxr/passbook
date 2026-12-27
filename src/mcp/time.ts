// The ledger stores UTC. The tools show the wall clock of the config's timezone (SPEC 4).

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timezone: string): Intl.DateTimeFormat {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timezone, f);
  }
  return f;
}

const two = (n: number): string => String(n).padStart(2, "0");

/**
 * A stored UTC instant as the local time in `timezone` with its UTC offset, to the
 * second: `2025-03-09T20:59:59.000Z` in Asia/Qatar is `2025-03-09T23:59:59+03:00`.
 */
export function localTime(utcIso: string, timezone: string): string {
  const ms = Date.parse(utcIso);
  if (Number.isNaN(ms)) throw new RangeError(`not a timestamp: ${utcIso}`);
  const seconds = Math.floor(ms / 1000) * 1000;
  const parts = formatter(timezone).formatToParts(seconds);
  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
  const offsetMinutes = Math.round((wall - seconds) / 60_000);
  const sign = offsetMinutes < 0 ? "-" : "+";
  const hours = Math.floor(Math.abs(offsetMinutes) / 60);
  const minutes = Math.abs(offsetMinutes) % 60;
  return `${new Date(wall).toISOString().slice(0, 19)}${sign}${two(hours)}:${two(minutes)}`;
}

/** `localTime`, keeping null for a time the ledger does not have. */
export function localTimeOrNull(utcIso: string | null, timezone: string): string | null {
  return utcIso === null ? null : localTime(utcIso, timezone);
}
