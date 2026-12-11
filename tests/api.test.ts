// Public tests of the API: a few sanity checks, not the graded tests. Add your own.
import { afterEach, beforeEach, expect, test } from "vitest";
import { startServer, type TestServer } from "./support/server.ts";

const FLIGHT = {
  aircraftId: "a1",
  originId: "LAX",
  destinationId: "SFO",
  departsAt: "2026-12-07T14:30:00.000Z",
};

let server: TestServer;
beforeEach(async () => {
  server = await startServer();
});
afterEach(() => server?.kill());

test("a booked flight is listed", async () => {
  const { status, body } = await server.book(FLIGHT);
  expect(status).toBe(201);
  expect(body).toMatchObject({
    ...FLIGHT,
    arrivesAt: "2026-12-07T15:52:00.000Z",
    status: "scheduled",
    version: 1,
  });
  expect(await server.list()).toEqual([body]);
});

test("an aircraft cannot be on two flights at once", async () => {
  await server.book(FLIGHT);
  const { status, body } = await server.book({
    ...FLIGHT,
    originId: "SEA",
    destinationId: "DEN",
  });
  expect(status).toBe(409);
  expect(body.error.code).toBe("aircraft_busy");
});
