// Calendar dates in a named timezone. The ledger stores UTC instants, and date filters
// arrive as `YYYY-MM-DD` in the user's zone (SPEC 4, 12).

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
