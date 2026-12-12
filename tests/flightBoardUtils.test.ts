import { expect, test } from "vitest";
import type { Flight } from "../shared/types.ts";
import {
  datetimeLocalAsUtc,
  isErrorBody,
  isFlight,
  mergeFlight,
  utcDeparture,
} from "../client/flightBoardUtils.ts";

const flightV1: Flight = {
  id: "flight-1",
  aircraftId: "a1",
  originId: "LAX",
  destinationId: "SFO",
  departsAt: "2026-12-07T14:30:00.000Z",
  arrivesAt: "2026-12-07T15:52:00.000Z",
  status: "scheduled",
  version: 1,
};

test("datetime-local values are converted as UTC", () => {
  expect(datetimeLocalAsUtc("2026-12-07T14:30")).toBe(
    "2026-12-07T14:30:00.000Z",
  );
  expect(utcDeparture("2026-12-07T14:30:00.000Z")).toBe(
    "2026-12-07 14:30",
  );
});

test("invalid calendar dates and malformed values are rejected", () => {
  expect(datetimeLocalAsUtc("2026-02-30T14:30")).toBeNull();
  expect(datetimeLocalAsUtc("2026-12-07")).toBeNull();
  expect(isFlight(null)).toBe(false);
  expect(isFlight([])).toBe(false);
  expect(isFlight({ ...flightV1, version: 0 })).toBe(false);
});

test("older versions are rejected and newer versions are accepted", () => {
  const flightV2: Flight = {
    ...flightV1,
    departsAt: "2026-12-07T16:30:00.000Z",
    arrivesAt: "2026-12-07T17:52:00.000Z",
    version: 2,
  };
  let merged = mergeFlight([flightV1], flightV2);
  merged = mergeFlight(merged, flightV1);
  expect(merged).toEqual([flightV2]);

  merged = mergeFlight([flightV1], flightV1);
  merged = mergeFlight(merged, flightV2);
  expect(merged).toEqual([flightV2]);
});

test("cancelled flights remain in version-aware state", () => {
  const cancelled: Flight = {
    ...flightV1,
    status: "cancelled",
    version: 3,
  };
  expect(mergeFlight([flightV1], cancelled)).toEqual([cancelled]);
});

test("error bodies validate supported codes and nested flight data", () => {
  expect(
    isErrorBody({
      error: {
        code: "stale_version",
        message: "The flight changed",
        flight: flightV1,
      },
    }),
  ).toBe(true);
  expect(
    isErrorBody({
      error: {
        code: "stale_version",
        message: "The flight changed",
        flight: { id: "broken" },
      },
    }),
  ).toBe(false);
  expect(isErrorBody({ error: { code: "unknown", message: "Bad" } })).toBe(
    false,
  );
});
