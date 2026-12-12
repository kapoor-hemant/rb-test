import type { FlightRequest } from "../shared/types.ts";

export const VALID_FLIGHT_REQUEST: FlightRequest = {
  aircraftId: "a1",
  originId: "LAX",
  destinationId: "SFO",
  departsAt: "2026-12-07T14:30:00.000Z",
};

export function flightRequest(
  overrides: Partial<FlightRequest> = {},
): FlightRequest {
  return { ...VALID_FLIGHT_REQUEST, ...overrides };
}
