// Types shared by the server and the board. PROVIDED - DO NOT MODIFY.

export interface Airport {
  id: string; // IATA code, e.g. "LAX"
  name: string;
  city: string;
  latitudeDeg: number;
  longitudeDeg: number;
}

export interface Aircraft {
  id: string;
  registration: string; // shown to dispatchers, e.g. "RB-101"
}

export interface Flight {
  id: string;
  aircraftId: string;
  originId: string;
  destinationId: string;
  departsAt: string; // UTC, as written by Date.toISOString()
  arrivesAt: string; // UTC, departsAt + flightMinutes(origin, destination)
  status: "scheduled" | "cancelled";
  version: number; // 1 when booked, +1 with every change
}

/** Body of POST /api/flights. */
export interface FlightRequest {
  aircraftId: string;
  originId: string;
  destinationId: string;
  departsAt: string;
}

/** Body of PATCH /api/flights/:id. `version` is the version the dispatcher was looking at. */
export type FlightChange =
  | { version: number; departsAt: string }
  | { version: number; status: "cancelled" };

export type ErrorCode =
  | "invalid_request"
  | "not_found"
  | "key_reused"
  | "stale_version"
  | "flight_cancelled"
  | "aircraft_busy";

/** Body of every error response. */
export interface ErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    flight?: Flight; // stale_version: the flight as it is now; aircraft_busy: a flight in the way
  };
}
