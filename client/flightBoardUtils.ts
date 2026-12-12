import type { ErrorBody, ErrorCode, Flight } from "../shared/types.ts";

const ERROR_CODES: readonly ErrorCode[] = [
  "invalid_request",
  "not_found",
  "key_reused",
  "stale_version",
  "flight_cancelled",
  "aircraft_busy",
];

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

export function isFlight(body: unknown): body is Flight {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const flight = body as Partial<Flight>;
  return (
    typeof flight.id === "string" &&
    flight.id.length > 0 &&
    typeof flight.aircraftId === "string" &&
    typeof flight.originId === "string" &&
    typeof flight.destinationId === "string" &&
    isUtcIso(flight.departsAt) &&
    isUtcIso(flight.arrivesAt) &&
    (flight.status === "scheduled" || flight.status === "cancelled") &&
    typeof flight.version === "number" &&
    Number.isSafeInteger(flight.version) &&
    flight.version > 0
  );
}

export function isErrorBody(body: unknown): body is ErrorBody {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const candidate = body as { error?: Partial<ErrorBody["error"]> };
  if (
    !candidate.error ||
    typeof candidate.error !== "object" ||
    typeof candidate.error.message !== "string" ||
    typeof candidate.error.code !== "string" ||
    !ERROR_CODES.includes(candidate.error.code as ErrorCode)
  )
    return false;
  if (Object.hasOwn(candidate.error, "flight")) {
    return isFlight(candidate.error.flight);
  }
  return true;
}

export function mergeFlight(flights: Flight[], incoming: Flight): Flight[] {
  const currentIndex = flights.findIndex((flight) => flight.id === incoming.id);
  if (currentIndex === -1) {
    return [...flights, incoming].sort(sortFlights);
  }

  const current = flights[currentIndex];
  if (incoming.version < current.version) return flights;

  const merged = [...flights];
  merged[currentIndex] = incoming;
  return merged.sort(sortFlights);
}

function sortFlights(left: Flight, right: Flight): number {
  return (
    left.departsAt.localeCompare(right.departsAt) ||
    left.id.localeCompare(right.id)
  );
}

export function utcDeparture(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

export function datetimeLocalAsUtc(value: string): string | null {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{3}))?$/.exec(
      value,
    );
  if (!match) return null;
  const [
    ,
    yearText,
    monthText,
    dayText,
    hourText,
    minuteText,
    secondText,
    millisecondText,
  ] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText ?? "0");
  const millisecond = Number(millisecondText ?? "0");
  const date = new Date(
    Date.UTC(year, month - 1, day, hour, minute, second, millisecond),
  );
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second ||
    date.getUTCMilliseconds() !== millisecond
  )
    return null;
  return date.toISOString();
}
