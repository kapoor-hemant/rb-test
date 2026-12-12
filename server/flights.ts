// YOUR CODE: the flights API (mounted at /api/flights).
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { Router, type Response } from "express";
import type { Database } from "./database.ts";
import { aircraft, airports, flightMinutes } from "../shared/fleet.ts";
import type {
  ErrorBody,
  Flight,
  FlightChange,
  FlightRequest,
} from "../shared/types.ts";
import { findAircraftConflict } from "./scheduling.ts";

interface FlightRow {
  id: string;
  aircraft_id: string;
  origin_id: string;
  destination_id: string;
  departs_at: string;
  arrives_at: string;
  status: "scheduled" | "cancelled";
  version: number;
}

interface IdempotencyRow {
  request_body: string;
  flight_id: string;
}

export function notifySubscribers(
  subscribers: Set<Response>,
  payload = "data: refresh\n\n",
): void {
  for (const subscriber of [...subscribers]) {
    try {
      if (subscriber.destroyed || subscriber.writableEnded) {
        subscribers.delete(subscriber);
        continue;
      }
      subscriber.write(payload);
    } catch {
      subscribers.delete(subscriber);
      try {
        subscriber.destroy();
      } catch {
        // Notification delivery is secondary to the database mutation.
      }
    }
  }
}

export function heartbeatSubscribers(subscribers: Set<Response>): void {
  notifySubscribers(subscribers, ": heartbeat\n\n");
}

const FLIGHT_SELECT_COLUMNS =
  "id, aircraft_id, origin_id, destination_id, departs_at, arrives_at, status, version";

function rowToFlight(row: FlightRow): Flight {
  return {
    id: row.id,
    aircraftId: row.aircraft_id,
    originId: row.origin_id,
    destinationId: row.destination_id,
    departsAt: row.departs_at,
    arrivesAt: row.arrives_at,
    status: row.status,
    version: row.version,
  };
}

function isUtcIso(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))
    return false;
  const milliseconds = Date.parse(value);
  return (
    Number.isFinite(milliseconds) &&
    new Date(milliseconds).toISOString() === value
  );
}

function sendError(
  response: Response,
  status: number,
  code: ErrorBody["error"]["code"],
  message: string,
  flight?: Flight,
) {
  const error: ErrorBody["error"] = { code, message };
  if (flight) error.flight = flight;
  response.status(status).json({ error });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateFlightRequest(body: unknown):
  | { valid: true; request: FlightRequest }
  | { valid: false } {
  if (!isRecord(body)) return { valid: false };
  const keys = Object.keys(body);
  if (
    keys.length !== 4 ||
    !keys.includes("aircraftId") ||
    !keys.includes("originId") ||
    !keys.includes("destinationId") ||
    !keys.includes("departsAt")
  )
    return { valid: false };

  const { aircraftId, originId, destinationId, departsAt } = body;
  if (
    typeof aircraftId !== "string" ||
    typeof originId !== "string" ||
    typeof destinationId !== "string" ||
    !isUtcIso(departsAt)
  )
    return { valid: false };
  if (!aircraft.some((item) => item.id === aircraftId)) return { valid: false };
  if (!airports.some((item) => item.id === originId)) return { valid: false };
  if (!airports.some((item) => item.id === destinationId))
    return { valid: false };
  if (originId === destinationId) return { valid: false };

  return {
    valid: true,
    request: { aircraftId, originId, destinationId, departsAt },
  };
}

function validateFlightChange(
  body: unknown,
):
  | { valid: true; change: FlightChange }
  | { valid: false } {
  if (!isRecord(body)) return { valid: false };
  if (
    typeof body.version !== "number" ||
    !Number.isSafeInteger(body.version) ||
    body.version < 1
  )
    return { valid: false };

  const hasDeparture = Object.hasOwn(body, "departsAt");
  const hasStatus = Object.hasOwn(body, "status");
  if (hasDeparture === hasStatus) return { valid: false };

  if (hasDeparture) {
    if (
      Object.keys(body).length !== 2 ||
      !isUtcIso(body.departsAt)
    )
      return { valid: false };
    return {
      valid: true,
      change: { version: body.version, departsAt: body.departsAt },
    };
  }

  if (
    Object.keys(body).length !== 2 ||
    body.status !== "cancelled"
  )
    return { valid: false };
  return {
    valid: true,
    change: { version: body.version, status: "cancelled" },
  };
}

function arrivalFor(
  departsAt: string,
  originId: string,
  destinationId: string,
): string {
  const origin = airports.find((item) => item.id === originId)!;
  const destination = airports.find((item) => item.id === destinationId)!;
  return new Date(
    Date.parse(departsAt) +
      flightMinutes(origin, destination) * 60 * 1000,
  ).toISOString();
}

/** `server` is only there in case your Part C needs it. */
export function createFlightsRouter(db: Database, server: Server): Router {
  const router = Router();
  const subscribers = new Set<Response>();

  const notify = () => {
    notifySubscribers(subscribers);
  };

  router.get("/events", (_request, response) => {
    response.status(200);
    response.setHeader("Content-Type", "text/event-stream");
    response.setHeader("Cache-Control", "no-cache");
    response.setHeader("Connection", "keep-alive");
    response.flushHeaders();
    subscribers.add(response);
    response.on("close", () => subscribers.delete(response));
  });

  const heartbeat = setInterval(() => {
    heartbeatSubscribers(subscribers);
  }, 15_000);
  heartbeat.unref();
  server.on("close", () => clearInterval(heartbeat));

  router.get("/", async (_request, response) => {
    const rows = await db.all<FlightRow>(
      `SELECT ${FLIGHT_SELECT_COLUMNS} FROM flights`,
    );
    const flights = rows
      .map(rowToFlight)
      .sort(
        (left, right) =>
          left.departsAt.localeCompare(right.departsAt) ||
          left.id.localeCompare(right.id),
      );
    response.status(200).json(flights);
  });

  router.post("/", async (request, response) => {
    const key = request.get("Idempotency-Key");
    if (!key?.trim()) {
      sendError(response, 400, "invalid_request", "An Idempotency-Key header is required");
      return;
    }
    const idempotencyKey = key;

    const validation = validateFlightRequest(request.body);
    if (!validation.valid) {
      sendError(response, 400, "invalid_request", "The flight request is invalid");
      return;
    }

    const flightRequest = validation.request;
    const requestBody = JSON.stringify({
      aircraftId: flightRequest.aircraftId,
      originId: flightRequest.originId,
      destinationId: flightRequest.destinationId,
      departsAt: flightRequest.departsAt,
    });

    const result = await db.transaction(async (tx) => {
      // Idempotency lookup comes before scheduling availability: if this key
      // already created the flight, retrying must return that flight rather
      // than treating the successful original booking as a new conflict.
      const idempotency = await tx.all<IdempotencyRow>(
        "SELECT request_body, flight_id FROM idempotency_keys WHERE key = ?",
        idempotencyKey,
      );
      if (idempotency.length) {
        if (idempotency[0].request_body !== requestBody)
          return { kind: "key_reused" as const };
        const existing = await tx.all<FlightRow>(
          `SELECT ${FLIGHT_SELECT_COLUMNS} FROM flights WHERE id = ?`,
          idempotency[0].flight_id,
        );
        return {
          kind: "replayed" as const,
          flight: existing.length ? rowToFlight(existing[0]) : undefined,
        };
      }

      const scheduled = await tx.all<FlightRow>(
        `SELECT ${FLIGHT_SELECT_COLUMNS} FROM flights WHERE aircraft_id = ? AND status = 'scheduled'`,
        flightRequest.aircraftId,
      );
      const candidate: Flight = {
        id: "",
        aircraftId: flightRequest.aircraftId,
        originId: flightRequest.originId,
        destinationId: flightRequest.destinationId,
        departsAt: flightRequest.departsAt,
        arrivesAt: arrivalFor(
          flightRequest.departsAt,
          flightRequest.originId,
          flightRequest.destinationId,
        ),
        status: "scheduled",
        version: 1,
      };
      const conflict = findAircraftConflict(candidate, scheduled.map(rowToFlight));
      if (conflict)
        return { kind: "busy" as const, flight: conflict };

      const id = randomUUID();
      await tx.run(
        "INSERT INTO flights (id, aircraft_id, origin_id, destination_id, departs_at, arrives_at, status, version) VALUES (?, ?, ?, ?, ?, ?, 'scheduled', 1)",
        id,
        flightRequest.aircraftId,
        flightRequest.originId,
        flightRequest.destinationId,
        flightRequest.departsAt,
        candidate.arrivesAt,
      );
      await tx.run(
        "INSERT INTO idempotency_keys (key, request_body, flight_id) VALUES (?, ?, ?)",
        idempotencyKey,
        requestBody,
        id,
      );
      const flight: Flight = { ...candidate, id };
      return { kind: "created" as const, flight };
    });

    if (result.kind === "key_reused") {
      sendError(response, 422, "key_reused", "This Idempotency-Key was used for a different flight request");
      return;
    }
    if (result.kind === "busy") {
      sendError(response, 409, "aircraft_busy", "The aircraft is busy", result.flight);
      return;
    }
    if (!result.flight) {
      sendError(response, 404, "not_found", "The booked flight could not be found");
      return;
    }

    if (result.kind === "created") notify();
    response.status(201).json(result.flight);
  });

  router.patch("/:id", async (request, response) => {
    const validation = validateFlightChange(request.body);
    if (!validation.valid) {
      sendError(response, 400, "invalid_request", "The flight change is invalid");
      return;
    }
    const change = validation.change;

    const result = await db.transaction(async (tx) => {
      const rows = await tx.all<FlightRow>(
        `SELECT ${FLIGHT_SELECT_COLUMNS} FROM flights WHERE id = ?`,
        request.params.id,
      );
      if (!rows.length) return { kind: "not_found" as const };
      const current = rowToFlight(rows[0]);

      if (change.version !== current.version)
        return { kind: "stale" as const, flight: current };
      if (current.status === "cancelled")
        return { kind: "cancelled" as const };

      if ("status" in change) {
        await tx.run(
          "UPDATE flights SET status = 'cancelled', version = version + 1 WHERE id = ?",
          current.id,
        );
        return {
          kind: "updated" as const,
          flight: { ...current, status: "cancelled", version: current.version + 1 },
        };
      }

      const arrivesAt = arrivalFor(
        change.departsAt,
        current.originId,
        current.destinationId,
      );
      const candidate: Flight = {
        ...current,
        departsAt: change.departsAt,
        arrivesAt,
      };
      const scheduled = await tx.all<FlightRow>(
        `SELECT ${FLIGHT_SELECT_COLUMNS} FROM flights WHERE aircraft_id = ? AND status = 'scheduled'`,
        current.aircraftId,
      );
      const conflict = findAircraftConflict(
        candidate,
        scheduled.map(rowToFlight),
      );
      if (conflict)
        return { kind: "busy" as const, flight: conflict };

      await tx.run(
        "UPDATE flights SET departs_at = ?, arrives_at = ?, version = version + 1 WHERE id = ?",
        change.departsAt,
        arrivesAt,
        current.id,
      );
      return {
        kind: "updated" as const,
        flight: { ...candidate, version: current.version + 1 },
      };
    });

    if (result.kind === "not_found") {
      sendError(response, 404, "not_found", "The flight was not found");
    } else if (result.kind === "stale") {
      sendError(response, 409, "stale_version", "The flight has changed", result.flight);
    } else if (result.kind === "cancelled") {
      sendError(response, 409, "flight_cancelled", "The flight is cancelled");
    } else if (result.kind === "busy") {
      sendError(response, 409, "aircraft_busy", "The aircraft is busy", result.flight);
    } else {
      notify();
      response.status(200).json(result.flight);
    }
  });

  return router;
}
