import { expect, test } from "bun:test";
import { isIsoDate, localDate, startOfDayUtc } from "./dates.ts";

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
