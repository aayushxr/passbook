import { expect, test } from "bun:test";
import {
  isIsoDate,
  isTimezone,
  localDate,
  localTime,
  localTimeOrNull,
  startOfDayUtc,
} from "./time.ts";

test("isIsoDate accepts real calendar dates only", () => {
  expect(isIsoDate("2025-03-10")).toBe(true);
  expect(isIsoDate("2024-02-29")).toBe(true);
  expect(isIsoDate("2025-02-29")).toBe(false);
  expect(isIsoDate("2025-13-01")).toBe(false);
  expect(isIsoDate("2025-3-10")).toBe(false);
  expect(isIsoDate("2025-03-10T00:00:00Z")).toBe(false);
  expect(isIsoDate("")).toBe(false);
});

test("startOfDayUtc gives local midnight as a UTC instant", () => {
  expect(startOfDayUtc("2025-03-10", "Asia/Qatar")).toBe("2025-03-09T21:00:00.000Z");
  expect(startOfDayUtc("2025-03-10", "UTC")).toBe("2025-03-10T00:00:00.000Z");
  expect(startOfDayUtc("2025-01-01", "Pacific/Kiritimati")).toBe("2024-12-31T10:00:00.000Z");
  expect(startOfDayUtc("2025-01-01", "Pacific/Pago_Pago")).toBe("2025-01-01T11:00:00.000Z");
  expect(startOfDayUtc("2025-06-01", "Asia/Kolkata")).toBe("2025-05-31T18:30:00.000Z");
});

test("startOfDayUtc follows daylight saving", () => {
  // New York changes at 02:00, so midnight of the day itself still has the old offset.
  expect(startOfDayUtc("2025-03-09", "America/New_York")).toBe("2025-03-09T05:00:00.000Z");
  expect(startOfDayUtc("2025-03-10", "America/New_York")).toBe("2025-03-10T04:00:00.000Z");
  expect(startOfDayUtc("2025-11-02", "America/New_York")).toBe("2025-11-02T04:00:00.000Z");
  expect(startOfDayUtc("2025-11-03", "America/New_York")).toBe("2025-11-03T05:00:00.000Z");
});

test("startOfDayUtc picks the first instant when midnight is skipped or repeated", () => {
  // Cairo went from 00:00 straight to 01:00 on 2023-04-28.
  expect(startOfDayUtc("2023-04-28", "Africa/Cairo")).toBe("2023-04-27T22:00:00.000Z");
  // Havana went from 01:00 back to 00:00 on 2023-11-05, so 00:00 happened twice.
  expect(startOfDayUtc("2023-11-05", "America/Havana")).toBe("2023-11-05T04:00:00.000Z");
});

test("startOfDayUtc rejects a bad date and a bad zone", () => {
  expect(() => startOfDayUtc("10/03/2025", "Asia/Qatar")).toThrow(RangeError);
  expect(() => startOfDayUtc("2025-03-10", "Mars/Olympus")).toThrow(RangeError);
});

test("localDate gives the calendar day in the zone", () => {
  expect(localDate("2025-03-09T20:59:59.000Z", "Asia/Qatar")).toBe("2025-03-09");
  expect(localDate("2025-03-09T21:00:00.000Z", "Asia/Qatar")).toBe("2025-03-10");
  expect(localDate("2025-03-09T21:00:00Z", "Asia/Qatar")).toBe("2025-03-10");
  expect(localDate("2025-01-01T03:00:00.000Z", "America/New_York")).toBe("2024-12-31");
  expect(() => localDate("yesterday", "Asia/Qatar")).toThrow(RangeError);
});

test("shows the wall clock of the timezone with its offset", () => {
  expect(localTime("2025-03-09T20:59:59.000Z", "Asia/Qatar")).toBe("2025-03-09T23:59:59+03:00");
  expect(localTime("2025-03-09T21:00:00.000Z", "Asia/Qatar")).toBe("2025-03-10T00:00:00+03:00");
  expect(localTime("2025-03-09T21:00:00.000Z", "UTC")).toBe("2025-03-09T21:00:00+00:00");
});

test("follows daylight saving and offsets that are not whole hours", () => {
  expect(localTime("2025-01-15T12:00:00.000Z", "America/New_York")).toBe(
    "2025-01-15T07:00:00-05:00",
  );
  expect(localTime("2025-07-15T12:00:00.000Z", "America/New_York")).toBe(
    "2025-07-15T08:00:00-04:00",
  );
  expect(localTime("2025-03-09T20:00:00.000Z", "Asia/Kolkata")).toBe("2025-03-10T01:30:00+05:30");
});

test("drops the fraction of a second and names the same instant", () => {
  const shown = localTime("2025-03-09T20:59:59.750Z", "Asia/Qatar");
  expect(shown).toBe("2025-03-09T23:59:59+03:00");
  expect(new Date(shown).toISOString()).toBe("2025-03-09T20:59:59.000Z");
});

test("null stays null, and a value that is not a time is an error", () => {
  expect(localTimeOrNull(null, "Asia/Qatar")).toBeNull();
  expect(localTimeOrNull("2025-03-09T21:00:00.000Z", "Asia/Qatar")).toBe(
    "2025-03-10T00:00:00+03:00",
  );
  expect(() => localTime("yesterday", "Asia/Qatar")).toThrow(RangeError);
});

test("isTimezone knows IANA zones only", () => {
  expect(isTimezone("Asia/Qatar")).toBe(true);
  expect(isTimezone("Mars/Olympus")).toBe(false);
});
