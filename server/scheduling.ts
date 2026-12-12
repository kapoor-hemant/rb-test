import { TURNAROUND_MINUTES } from "../shared/fleet.ts";
import type { Flight } from "../shared/types.ts";

export function flightStartAndEnd(flight: Flight): { start: number; end: number } {
  const start = Date.parse(flight.departsAt);
  const end =
    Date.parse(flight.arrivesAt) + TURNAROUND_MINUTES * 60 * 1000;
  return { start, end };
}

export function flightsOverlap(
  candidate: Flight,
  existing: Flight,
): boolean {
  const candidateInterval = flightStartAndEnd(candidate);
  const existingInterval = flightStartAndEnd(existing);
  return (
    candidateInterval.start < existingInterval.end &&
    existingInterval.start < candidateInterval.end
  );
}

export function findAircraftConflict(
  candidate: Flight,
  flights: Flight[],
): Flight | undefined {
  const conflicts = flights
    .filter(
      (flight) =>
        flight.id !== candidate.id &&
        flight.status === "scheduled" &&
        flight.aircraftId === candidate.aircraftId &&
        flightsOverlap(candidate, flight),
    )
    .sort(
      (left, right) =>
        left.departsAt.localeCompare(right.departsAt) ||
        left.id.localeCompare(right.id),
    );
  return conflicts[0];
}
