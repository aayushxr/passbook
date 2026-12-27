// Times and calendar dates in a named timezone. The ledger stores UTC instants. Banks print
// local times, date filters arrive as `YYYY-MM-DD`, and the tools show the wall clock of the
// config's zone (SPEC 4, 6.2, 12).

const DAY_MS = 86_400_000;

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

/** False when the runtime does not know the zone. */
export function isTimezone(timezone: string): boolean {
  try {
    formatter(timezone);
    return true;
  } catch {
    return false;
  }
}

/** The wall clock in `timezone` at a UTC instant, read as if it were UTC, in ms. */
function wallClock(utcMs: number, timezone: string): number {
  const parts = formatter(timezone).formatToParts(utcMs);
  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
}

function offsetMs(utcMs: number, timezone: string): number {
  return wallClock(utcMs, timezone) - Math.floor(utcMs / 1000) * 1000;
}

/** The instant at which a clock in the zone shows the wall time, given as if it were UTC. */
export function zonedToUtc(wall: number, timezone: string): number {
  const firstGuess = wall - offsetMs(wall, timezone);
  return wall - offsetMs(firstGuess, timezone);
}

/** True for a real calendar date written `YYYY-MM-DD`. */
export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/**
 * The UTC instant at which the calendar day `date` begins in `timezone`, as the ISO
 * string the ledger stores. When clocks jump over midnight the day begins at the first
 * instant that exists.
 */
export function startOfDayUtc(date: string, timezone: string): string {
  if (!isIsoDate(date)) throw new RangeError(`not a YYYY-MM-DD date: ${date}`);
  const wall = Date.parse(`${date}T00:00:00Z`);
  // The zone's offset a day either side covers any change at this midnight.
  const before = offsetMs(wall - DAY_MS, timezone);
  const after = offsetMs(wall + DAY_MS, timezone);
  const candidates = [wall - before, wall - after].sort((a, b) => a - b);
  const exact = candidates.find((utc) => wallClock(utc, timezone) === wall);
  // No instant shows 00:00, so the clocks skipped it. The old offset lands just after.
  return new Date(exact ?? wall - before).toISOString();
}

/** The calendar date, `YYYY-MM-DD`, that a UTC ISO instant falls on in `timezone`. */
export function localDate(utcIso: string, timezone: string): string {
  const ms = Date.parse(utcIso);
  if (Number.isNaN(ms)) throw new RangeError(`not a timestamp: ${utcIso}`);
  return new Date(wallClock(ms, timezone)).toISOString().slice(0, 10);
}

const two = (n: number): string => String(n).padStart(2, "0");

/**
 * A stored UTC instant as the local time in `timezone` with its UTC offset, to the
 * second: `2025-03-09T20:59:59.000Z` in Asia/Qatar is `2025-03-09T23:59:59+03:00`.
 */
export function localTime(utcIso: string, timezone: string): string {
  const ms = Date.parse(utcIso);
  if (Number.isNaN(ms)) throw new RangeError(`not a timestamp: ${utcIso}`);
  const wall = wallClock(ms, timezone);
  const offsetMinutes = Math.round(offsetMs(ms, timezone) / 60_000);
  const sign = offsetMinutes < 0 ? "-" : "+";
  const hours = Math.floor(Math.abs(offsetMinutes) / 60);
  const minutes = Math.abs(offsetMinutes) % 60;
  return `${new Date(wall).toISOString().slice(0, 19)}${sign}${two(hours)}:${two(minutes)}`;
}

/** `localTime`, keeping null for a time the ledger does not have. */
export function localTimeOrNull(utcIso: string | null, timezone: string): string | null {
  return utcIso === null ? null : localTime(utcIso, timezone);
}
