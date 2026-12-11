// Public tests of the API: a few sanity checks, not the graded tests. Add your own.
import { afterEach, beforeEach, expect, test } from "vitest";
import { setTimeout as sleep } from "node:timers/promises";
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

test("an exact 45-minute turnaround is allowed", async () => {
  await server.book(FLIGHT);
  const { status } = await server.book(
    {
      aircraftId: "a1",
      originId: "SFO",
      destinationId: "LAX",
      departsAt: "2026-12-07T16:37:00.000Z",
    },
  );
  expect(status).toBe(201);
});

test("a 44-minute turnaround is refused", async () => {
  await server.book(FLIGHT);
  const { status, body } = await server.book({
    aircraftId: "a1",
    originId: "SFO",
    destinationId: "LAX",
    departsAt: "2026-12-07T16:36:00.000Z",
  });
  expect(status).toBe(409);
  expect(body.error.code).toBe("aircraft_busy");
});

test("idempotency reuses a successful booking and rejects a changed body", async () => {
  const first = await server.book(FLIGHT, "booking-one");
  const repeated = await server.book(FLIGHT, "booking-one");
  expect(repeated.status).toBe(201);
  expect(repeated.body).toEqual(first.body);

  const changed = await server.book(
    { ...FLIGHT, originId: "SEA" },
    "booking-one",
  );
  expect(changed.status).toBe(422);
  expect(changed.body.error.code).toBe("key_reused");
});

test("a stale change to a cancelled flight reports stale_version", async () => {
  const booking = await server.book(FLIGHT);
  const cancelled = await server.change(booking.body.id, {
    version: 1,
    status: "cancelled",
  });
  expect(cancelled.status).toBe(200);

  const stale = await server.change(booking.body.id, {
    version: 1,
    departsAt: "2026-12-07T18:30:00.000Z",
  });
  expect(stale.status).toBe(409);
  expect(stale.body.error.code).toBe("stale_version");
  expect(stale.body.error.flight).toMatchObject({
    id: booking.body.id,
    status: "cancelled",
    version: 2,
  });
});

test("cancelled flights do not occupy the aircraft", async () => {
  const first = await server.book(FLIGHT);
  await server.change(first.body.id, {
    version: 1,
    status: "cancelled",
  });
  const second = await server.book({
    ...FLIGHT,
    departsAt: "2026-12-07T14:31:00.000Z",
  });
  expect(second.status).toBe(201);
});

test("twenty overlapping simultaneous requests leave only one booking", async () => {
  const answers = await Promise.all(
    Array.from({ length: 20 }, (_, index) =>
      server.book(
        {
          aircraftId: "a1",
          originId: "LAX",
          destinationId: "SFO",
          departsAt: `2026-12-07T${String(14 + Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}:00.000Z`,
        },
        `concurrent-${index}`,
      ),
    ),
  );
  const successes = answers.filter((answer) => answer.status === 201);
  expect(successes).toHaveLength(1);
  for (const answer of answers) {
    if (answer.status !== 201)
      expect(answer.body.error.code).toBe("aircraft_busy");
  }
  const flights = await server.list();
  expect(flights.filter((flight) => flight.status === "scheduled")).toHaveLength(1);
});

test("eighty repeated bookings survive an in-flight retry and restart", async () => {
  const answers = await Promise.all(
    Array.from({ length: 80 }, () => server.book(FLIGHT, "retry-restart")),
  );
  expect(answers.every((answer) => answer.status === 201)).toBe(true);
  expect(await server.list()).toHaveLength(1);

  await server.kill();
  await server.restart();
  const repeated = await server.book(FLIGHT, "retry-restart");
  expect(repeated.status).toBe(201);
  expect(await server.list()).toHaveLength(1);
});

test("PATCH error precedence follows invalid, not-found, stale, cancelled", async () => {
  const malformed = await server.change("missing", {
    version: 1,
  } as never);
  expect(malformed.status).toBe(400);
  expect(malformed.body.error.code).toBe("invalid_request");

  const missing = await server.change("missing", {
    version: 1,
    status: "cancelled",
  });
  expect(missing.status).toBe(404);
  expect(missing.body.error.code).toBe("not_found");

  const booking = await server.book(FLIGHT);
  await server.change(booking.body.id, {
    version: 1,
    status: "cancelled",
  });
  const matchingCancelled = await server.change(booking.body.id, {
    version: 2,
    status: "cancelled",
  });
  expect(matchingCancelled.status).toBe(409);
  expect(matchingCancelled.body.error.code).toBe("flight_cancelled");
});

test("a refused booking does not consume its idempotency key", async () => {
  const blocker = await server.book(FLIGHT, "blocker-key");
  expect(blocker.status).toBe(201);

  const retriedRequest = {
    ...FLIGHT,
    aircraftId: "a1",
    originId: "SEA",
    destinationId: "DEN",
  };
  const refused = await server.book(retriedRequest, "available-key");
  expect(refused.status).toBe(409);
  expect(refused.body.error.code).toBe("aircraft_busy");

  await server.change(blocker.body.id, {
    version: 1,
    status: "cancelled",
  });

  const retried = await server.book(retriedRequest, "available-key");
  expect(retried.status).toBe(201);
  expect(await server.list()).toHaveLength(2);
});

test("server is killed during 80 in-flight bookings and retries remain deduplicated", async () => {
  const pending = Promise.allSettled(
    Array.from({ length: 80 }, () =>
      server.book(
        {
          aircraftId: "a1",
          originId: "LAX",
          destinationId: "SFO",
          departsAt: "2026-12-07T14:30:00.000Z",
        },
        "crash-proof-key",
      ),
    ),
  );

  let committedId: string | undefined;
  for (let attempt = 0; attempt < 100 && !committedId; attempt++) {
    const flights = await server.list();
    const match = flights.find((flight) => flight.status === "scheduled");
    if (match) committedId = match.id;
    if (!committedId) await sleep(10);
  }
  expect(committedId).toBeDefined();

  await server.kill();
  const settled = await pending;
  await server.restart();

  const flights = await server.list();
  expect(flights.filter((flight) => flight.status === "scheduled")).toHaveLength(1);
  expect(flights.find((flight) => flight.status === "scheduled")?.id).toBe(committedId);
  expect(settled).toHaveLength(80);

  const retriedIds: string[] = [];
  for (let attempt = 0; attempt < 80; attempt++) {
    const repeated = await server.book(FLIGHT, "crash-proof-key");
    expect(repeated.status).toBe(201);
    retriedIds.push(repeated.body.id);
  }
  expect(new Set(retriedIds).size).toBe(1);
  expect(retriedIds[0]).toBe(committedId);
  const retried = await server.list();
  expect(retried.filter((flight) => flight.status === "scheduled")).toHaveLength(1);
  expect(retried[0]).toMatchObject(FLIGHT);
});

test("mixed concurrent updates leave no overlapping scheduled flights", async () => {
  const base = await server.book({
    aircraftId: "a1",
    originId: "LAX",
    destinationId: "SFO",
    departsAt: "2026-12-07T14:30:00.000Z",
  });

  const answers = await Promise.all([
    ...Array.from({ length: 5 }, () =>
      server.change(base.body.id, {
        version: 1,
        departsAt: "2026-12-07T17:00:00.000Z",
      }),
    ),
    ...Array.from({ length: 5 }, () =>
      server.change(base.body.id, {
        version: 1,
        status: "cancelled",
      }),
    ),
    ...Array.from({ length: 5 }, () =>
      server.change(base.body.id, {
        version: 999,
        departsAt: "2026-12-07T18:00:00.000Z",
      }),
    ),
    ...Array.from({ length: 5 }, (_, index) =>
      server.book({
        aircraftId: "a1",
        originId: "SEA",
        destinationId: "DEN",
        departsAt: `2026-12-07T${String(20 + index).padStart(2, "0")}:00:00.000Z`,
      }),
    ),
  ]);

  expect(answers.some((answer) => answer.status === 200)).toBe(true);
  const flights = await server.list();
  const scheduled = flights.filter(
    (flight) => flight.status === "scheduled" && flight.aircraftId === "a1",
  );
  for (let left = 0; left < scheduled.length; left++) {
    for (let right = left + 1; right < scheduled.length; right++) {
      const leftStart = Date.parse(scheduled[left].departsAt);
      const leftEnd = Date.parse(scheduled[left].arrivesAt) + 45 * 60_000;
      const rightStart = Date.parse(scheduled[right].departsAt);
      const rightEnd = Date.parse(scheduled[right].arrivesAt) + 45 * 60_000;
      expect(leftStart < rightEnd && rightStart < leftEnd).toBe(false);
    }
  }
});
