// Public tests of the API: a few sanity checks, not the graded tests. Add your own.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Response as ServerResponse } from "express";
import { ServerResponse as NodeServerResponse } from "node:http";
import { EventSource } from "eventsource";
import { setTimeout as sleep } from "node:timers/promises";
import { startServer, type TestServer } from "./support/server.ts";
import { VALID_FLIGHT_REQUEST as FLIGHT } from "./fixtures.ts";
import { heartbeatSubscribers, notifySubscribers } from "../server/flights.ts";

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

test("SIGKILL during 80 distinct bookings preserves every logical booking", async () => {
  const aircraftIds = ["a1", "a2", "a3", "a4"];
  const originIds = ["LAX", "SEA", "JFK", "DEN"];
  const destinationIds = ["SFO", "PHX", "ORD", "MIA"];
  const requests = Array.from({ length: 80 }, (_, index) => {
    const aircraftIndex = index % 4;
    const slot = Math.floor(index / 4);
    const departsAt = new Date(
      Date.UTC(2026, 11, 7, slot * 12),
    ).toISOString();
    return {
      key: `crash-distinct-${index}`,
      request: {
        aircraftId: aircraftIds[aircraftIndex],
        originId: originIds[(aircraftIndex + slot) % originIds.length],
        destinationId: destinationIds[(aircraftIndex + slot + 1) % destinationIds.length],
        departsAt,
      },
    };
  });

  let settledCount = 0;
  let resolveFirst: (answer: { index: number; status: number; body: unknown }) => void =
    () => {};
  const firstSuccess = new Promise<{ index: number; status: number; body: unknown }>(
    (resolve) => {
      resolveFirst = resolve;
    },
  );

  const outcomes = Promise.allSettled(
    requests.map((entry, index) =>
      server.book(entry.request, entry.key).then((answer) => {
        settledCount++;
        if (answer.status === 201) {
          resolveFirst({ index, status: answer.status, body: answer.body });
        }
        return { index, answer };
      }).catch((error) => {
        settledCount++;
        return { index, error };
      }),
    ),
  );

  const first = await firstSuccess;
  expect(first.status).toBe(201);
  expect(settledCount).toBeLessThan(80);

  await server.kill();
  const originalOutcomes = await outcomes;
  await server.restart();

  const successfulOriginalIds = new Map<string, string>();
  for (const outcome of originalOutcomes) {
    if (outcome.status !== "fulfilled") continue;
    const result = outcome.value as {
      index: number;
      answer?: { status: number; body: { id?: string } };
    };
    if (result.answer?.status === 201 && result.answer.body.id) {
      successfulOriginalIds.set(
        requests[result.index].key,
        result.answer.body.id,
      );
    }
  }

  const retryIds: string[] = [];
  for (const entry of requests) {
    const retried = await server.book(entry.request, entry.key);
    if (retried.status !== 201) {
      throw new Error(
        `Retry ${entry.key} returned ${retried.status}: ${JSON.stringify(retried.body)} for ${JSON.stringify(entry.request)}`,
      );
    }
    retryIds.push(retried.body.id);
    const originalId = successfulOriginalIds.get(entry.key);
    if (originalId) expect(retried.body.id).toBe(originalId);
  }

  expect(new Set(retryIds).size).toBe(80);
  const finalFlights = await server.list();
  expect(finalFlights).toHaveLength(80);
  expect(finalFlights.filter((flight) => flight.status === "scheduled")).toHaveLength(80);

  for (let left = 0; left < finalFlights.length; left++) {
    for (let right = left + 1; right < finalFlights.length; right++) {
      const firstFlight = finalFlights[left];
      const secondFlight = finalFlights[right];
      if (
        firstFlight.status !== "scheduled" ||
        secondFlight.status !== "scheduled" ||
        firstFlight.aircraftId !== secondFlight.aircraftId
      ) continue;
      const firstStart = Date.parse(firstFlight.departsAt);
      const firstEnd = Date.parse(firstFlight.arrivesAt) + 45 * 60_000;
      const secondStart = Date.parse(secondFlight.departsAt);
      const secondEnd = Date.parse(secondFlight.arrivesAt) + 45 * 60_000;
      expect(firstStart < secondEnd && secondStart < firstEnd).toBe(false);
    }
  }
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

test("missing, blank, malformed and unknown booking requests return invalid_request", async () => {
  const post = (body: unknown, key?: string) =>
    fetch(`${server.url}/api/flights`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(key === undefined ? {} : { "Idempotency-Key": key }),
      },
      body: JSON.stringify(body),
    }).then(async (response) => ({
      status: response.status,
      body: await response.json(),
    }));

  const missingKey = await post(FLIGHT);
  expect(missingKey.status).toBe(400);
  expect(missingKey.body.error.code).toBe("invalid_request");

  const blankKey = await post(FLIGHT, "   ");
  expect(blankKey.status).toBe(400);
  expect(blankKey.body.error.code).toBe("invalid_request");

  const invalidJson = await fetch(`${server.url}/api/flights`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": "invalid-json",
    },
    body: "{",
  });
  expect(invalidJson.status).toBe(400);
  expect((await invalidJson.json()).error.code).toBe("invalid_request");

  const unknownAircraft = await post({
    ...FLIGHT,
    aircraftId: "a999",
  }, "unknown-aircraft");
  expect(unknownAircraft.status).toBe(400);
  expect(unknownAircraft.body.error.code).toBe("invalid_request");

  const unknownAirport = await post({
    ...FLIGHT,
    originId: "XXX",
  }, "unknown-airport");
  expect(unknownAirport.status).toBe(400);
  expect(unknownAirport.body.error.code).toBe("invalid_request");

  const sameAirport = await post({
    ...FLIGHT,
    destinationId: "LAX",
  }, "same-airport");
  expect(sameAirport.status).toBe(400);
  expect(sameAirport.body.error.code).toBe("invalid_request");

  const malformedDate = await post({
    ...FLIGHT,
    departsAt: "2026-02-30T14:30:00.000Z",
  }, "malformed-date");
  expect(malformedDate.status).toBe(400);
  expect(malformedDate.body.error.code).toBe("invalid_request");
});

test("invalid PATCH versions and change shapes are invalid_request", async () => {
  const booking = await server.book(FLIGHT);
  const invalidVersion = await server.change(booking.body.id, {
    version: 0,
    status: "cancelled",
  });
  expect(invalidVersion.status).toBe(400);
  expect(invalidVersion.body.error.code).toBe("invalid_request");

  const invalidShape = await fetch(`${server.url}/api/flights/${booking.body.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      version: 1,
      departsAt: "2026-12-07T15:30:00.000Z",
      status: "cancelled",
    }),
  });
  expect(invalidShape.status).toBe(400);
  expect((await invalidShape.json()).error.code).toBe("invalid_request");

  expect((await server.list())[0].version).toBe(1);
});

test("conflicts are detected before and after an existing flight", async () => {
  await server.book({
    aircraftId: "a3",
    originId: "LAX",
    destinationId: "SFO",
    departsAt: "2026-12-07T12:00:00.000Z",
  });

  const before = await server.book({
    aircraftId: "a3",
    originId: "SEA",
    destinationId: "DEN",
    departsAt: "2026-12-07T11:30:00.000Z",
  });
  expect(before.status).toBe(409);
  expect(before.body.error.code).toBe("aircraft_busy");

  const after = await server.book({
    aircraftId: "a3",
    originId: "SEA",
    destinationId: "DEN",
    departsAt: "2026-12-07T13:30:00.000Z",
  });
  expect(after.status).toBe(409);
  expect(after.body.error.code).toBe("aircraft_busy");
});

test("refused PATCH leaves flight data and version unchanged", async () => {
  const booking = await server.book(FLIGHT);
  const stale = await server.change(booking.body.id, {
    version: 999,
    departsAt: "2026-12-07T18:30:00.000Z",
  });
  expect(stale.status).toBe(409);
  expect(stale.body.error.code).toBe("stale_version");

  const after = await server.list();
  expect(after).toEqual([booking.body]);
  expect(after[0].version).toBe(1);
});

test("SSE notifies only for a new booking, not an idempotent replay", async () => {
  let notificationCount = 0;
  const events = new EventSource(`${server.url}/api/flights/events`);
  await new Promise<void>((resolve, reject) => {
    events.onopen = () => resolve();
    events.onerror = () => reject(new Error("SSE connection failed"));
  });
  events.onmessage = () => {
    notificationCount++;
  };

  try {
    const first = await server.book(FLIGHT, "sse-idempotency-key");
    expect(first.status).toBe(201);
    for (let attempt = 0; attempt < 100 && notificationCount < 1; attempt++)
      await sleep(10);
    expect(notificationCount).toBe(1);

    const replay = await server.book(FLIGHT, "sse-idempotency-key");
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(first.body.id);
    await sleep(100);
    expect(notificationCount).toBe(1);

    const keyMismatch = await server.book(
      { ...FLIGHT, originId: "SEA" },
      "sse-idempotency-key",
    );
    expect(keyMismatch.status).toBe(422);
    expect(keyMismatch.body.error.code).toBe("key_reused");
    await sleep(100);
    expect(notificationCount).toBe(1);
  } finally {
    events.close();
  }
});

test("subscriber helper removes failed and unusable subscribers and reaches healthy ones", () => {
  const brokenDestroy = vi.fn();
  const broken = {
    destroyed: false,
    writableEnded: false,
    write: vi.fn(() => {
      throw new Error("subscriber disconnected");
    }),
    destroy: brokenDestroy,
  } as unknown as ServerResponse;
  const healthyWrite = vi.fn(() => true);
  const healthy = {
    destroyed: false,
    writableEnded: false,
    write: healthyWrite,
  } as unknown as ServerResponse;
  const subscribers = new Set<ServerResponse>([broken, healthy]);

  notifySubscribers(subscribers);
  expect(subscribers.has(broken)).toBe(false);
  expect(subscribers.has(healthy)).toBe(true);
  expect(healthyWrite).toHaveBeenCalledWith("data: refresh\n\n");
  expect(brokenDestroy).toHaveBeenCalledOnce();
});

test("subscriber helper removes already unusable subscribers", () => {
  const destroyed = {
    destroyed: true,
    writableEnded: false,
    write: vi.fn(),
  } as unknown as ServerResponse;
  const ended = {
    destroyed: false,
    writableEnded: true,
    write: vi.fn(),
  } as unknown as ServerResponse;
  const healthyWrite = vi.fn(() => true);
  const healthy = {
    destroyed: false,
    writableEnded: false,
    write: healthyWrite,
  } as unknown as ServerResponse;
  const subscribers = new Set<ServerResponse>([destroyed, ended, healthy]);

  notifySubscribers(subscribers);
  expect(subscribers).toEqual(new Set([healthy]));
  expect(healthyWrite).toHaveBeenCalledOnce();
});

test("heartbeat failures remove broken subscribers without blocking healthy ones", () => {
  const brokenDestroy = vi.fn(() => {
    throw new Error("destroy failed");
  });
  const broken = {
    destroyed: false,
    writableEnded: false,
    write: vi.fn(() => {
      throw new Error("heartbeat write failed");
    }),
    destroy: brokenDestroy,
  } as unknown as ServerResponse;
  const healthyWrite = vi.fn(() => true);
  const healthy = {
    destroyed: false,
    writableEnded: false,
    write: healthyWrite,
  } as unknown as ServerResponse;
  const subscribers = new Set<ServerResponse>([broken, healthy]);

  expect(() => heartbeatSubscribers(subscribers)).not.toThrow();
  expect(subscribers).toEqual(new Set([healthy]));
  expect(healthyWrite).toHaveBeenCalledWith(": heartbeat\n\n");
});

test("real POST success survives notification write failure", async () => {
  const events = new EventSource(`${server.url}/api/flights/events`);
  await new Promise<void>((resolve, reject) => {
    events.onopen = () => resolve();
    events.onerror = () => reject(new Error("SSE connection failed"));
  });

  const brokenWrite = vi.spyOn(
    NodeServerResponse.prototype,
    "write",
  ).mockImplementation(function (
    this: NodeServerResponse,
    chunk: unknown,
  ): boolean {
    if (typeof chunk === "string" && chunk.startsWith("data: refresh")) {
      throw new Error("subscriber disconnected");
    }
    return true;
  });

  try {
    const booking = await server.book(FLIGHT, "notification-isolation-key");
    expect(booking.status).toBe(201);
  } finally {
    brokenWrite.mockRestore();
    events.close();
  }
});

test("real PATCH success survives notification write failure", async () => {
  const booking = await server.book(FLIGHT, "patch-notification-key");
  expect(booking.status).toBe(201);

  const events = new EventSource(`${server.url}/api/flights/events`);
  await new Promise<void>((resolve, reject) => {
    events.onopen = () => resolve();
    events.onerror = () => reject(new Error("SSE connection failed"));
  });

  const brokenWrite = vi.spyOn(
    NodeServerResponse.prototype,
    "write",
  ).mockImplementation(function (
    this: NodeServerResponse,
    chunk: unknown,
  ): boolean {
    if (typeof chunk === "string" && chunk.startsWith("data: refresh")) {
      throw new Error("subscriber disconnected");
    }
    return true;
  });

  try {
    const changed = await server.change(booking.body.id, {
      version: 1,
      departsAt: "2026-12-07T15:30:00.000Z",
    });
    expect(changed.status).toBe(200);
  } finally {
    brokenWrite.mockRestore();
    events.close();
  }
});
