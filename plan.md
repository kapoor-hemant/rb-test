# Ribbit Dispatch Board Implementation Plan

## 1. Requirements summary

Build the required flight API and React dispatch board, with live updates as an optional third phase only after Parts A and B are verified. The solution must remain correct under concurrent requests, duplicate bookings, stale client edits, cancellation, and process crashes.

## 2. Existing architecture

- `server/index.ts` provides Express, SQLite, and mounting of `createFlightsRouter(db, server)`.
- `server/database.ts` supplies serialized transactions and asynchronous SQL through `openDatabase()`.
- `server/schema.sql` is executed on every process start and must be restart-safe.
- `shared/fleet.ts` and `shared/types.ts` provide aircraft, airports, route-duration, turnaround, and API types.
- `client/FlightBoard.tsx` owns the board UI today but has no data or actions.
- `client/AirportMap.tsx` is provided and accepts the full flight list plus airport-selection callbacks.
- `tests/support/server.ts` can kill/restart the real process and manipulate HTTP answers.
- `tests/support/board.tsx` provides jsdom HTTP forwarding and a map stand-in.

## 3. Part A: Database design

### Flight persistence

Add an `IF NOT EXISTS` table for flights containing:

- stable text `id`
- aircraft, origin, and destination text IDs
- UTC departure and arrival ISO strings
- scheduled/cancelled status
- integer optimistic-lock version
- unique database constraints appropriate to the idempotency model

Use a unique constraint on flight ID and indexes for aircraft plus departure/time lookups.

### Idempotency persistence

Add an `IF NOT EXISTS` table mapping a permanent `Idempotency-Key` to:

- the canonical request body
- the resulting flight ID

Canonicalize only by validated fields, not incidental JSON key order or whitespace. Store the key and body within the same database transaction as the flight insertion so a crash cannot confirm a booking without preserving repeatability.

A key with the same canonical body returns the existing flight with `201`; a key with a different body returns `422 key_reused`. A refused booking must not insert or reuse the key.

## 4. API validation and error precedence

### GET

1. Read all flights, including cancelled flights.
2. Sort deterministically by departure ISO time and then by stable ID as a tie-breaker.
3. Serialize rows as `Flight` objects with no extra fields.

### POST

1. Validate that `Idempotency-Key` is present and nonblank.
2. Validate JSON shape and required strings.
3. Validate departure as an ISO UTC string equivalent to `Date.toISOString()` format.
4. Validate known aircraft and airport IDs and ensure origin differs from destination.
5. Preserve this validation order so malformed input precedes key-reuse or aircraft conflicts.
6. Run key lookup, flight insertion, and key persistence in one `transaction()`:
   - find an existing key first;
   - if matched, return the existing flight with `201`;
   - if mismatched, return `422`;
   - otherwise validate aircraft availability using only scheduled flights;
   - insert only after the conflict check passes;
   - persist key mapping and flight together.

### PATCH

1. Validate the flight ID and malformed body fields.
2. Return `404 not_found` when the flight does not exist.
3. Check whether it is cancelled before applying either reschedule or cancellation.
4. Check the submitted version before mutating.
5. Apply only one allowed change shape: new `departsAt`, or `status: "cancelled"`.
6. For reschedule, validate the date and route-derived arrival, then use a transaction to recheck version/cancellation and aircraft conflicts.
7. Increment version exactly once for a successful change.
8. Return `409 stale_version` with the current flight for a stale version.
9. Return `409 flight_cancelled` before stale-version/cancelled precedence where both apply.
10. Return `409 aircraft_busy` with the blocking flight for a reschedule conflict.

The error table defines priority. For simultaneous PATCH operations, version and scheduling checks occur inside the same serialized transaction. No API implementation step should issue SQL outside the transaction for mutations.

## 5. Aircraft turnaround algorithm

For every scheduled flight, compute:

- departure: parsed `departsAt`
- arrival: parsed `arrivesAt`
- candidate new arrival: departure plus `flightMinutes(origin, destination)`

Ignore the flight itself and cancelled flights. Conflict exists when either interval overlaps the candidate's `flightMinutes` + 45-minute ground period outside a valid boundary:

- candidate departs before another departure and candidate arrival/45-minute turnaround does not end on or before that flight's departure;
- candidate departure is too close after another flight's arrival/ground turnaround;
- or the intervals overlap after accounting for duration.

A precise pairwise condition is:

`candidateDepart < existingArrive + 45m` and
`existingDepart < candidateArrive + 45m`

This direction uses the 45-minute minimum on both sides and also flags both overlap directions correctly. Exactly 45 minutes is allowed because the rule should require `newDeparture >= existingArrival + 45`, or `newArrival + 45 <= existingDeparture`.

When a conflict is found, return the deterministic “flight in the way” row, preferably the earliest conflicting departure. Cancelled flights remain in persistence but are excluded.

## 6. Concurrency and crash correctness

- All mutation decisions and writes use `Database.transaction()`, whose serialized `BEGIN IMMEDIATE` behavior prevents lost updates.
- Idempotency key lookup and flight insert are one transaction, preventing two simultaneous first attempts or crash windows from producing duplicates.
- PATCH mutations re-read the current flight and all scheduled flights inside the transaction.
- SQLite's WAL and committed return semantics preserve confirmed writes across SIGKILL.
- HTTP-confirmed work is only returned after the transaction promise resolves.
- No in-memory-only deduplication is used, because it would disappear on restart.
- A lost HTTP answer is safe because the client retries with the same idempotency key and because the server transaction persists the mapping.

## 7. Part B: Board state and interactions

### Initial and live state

- Maintain flights, loading, and visible problem state in React.
- Load `GET /api/flights` once on mount.
- Merge successful mutations into local state immediately and sort locally.
- Map receives scheduled flights and the selected airport state.

### Semantics and accessibility

- Render a `<table aria-label="Flights">` with registration, origin, destination, formatted local text, and status.
- Format UTC ISO strings as `YYYY-MM-DD HH:mm`, never timezone-convert in display.
- Airport filter shows a flight only if origin or destination equals the selected airport.
- Render the booking form with `<form aria-label="Book a flight">`, plain labeled `<select>/<input>/<button>` controls, and a Book button.
- Registration options use `RB-101` style labels while values use aircraft IDs.
- Airport options contain IATA codes in their accessible names.
- Render cancel and reschedule controls in the corresponding scheduled row.
- Show reschedule input and Save button only after that row’s Reschedule button is activated.
- Use one `<div role="alert">` or equivalent problem region, clearing it after a successful mutation or a valid retry context.

### Booking

- Keep every entered value in component state across API failures.
- Generate one idempotency key per logical form submission session.
- Keep the key stable during double-clicks or retries caused by a lost answer.
- On success, add or replace the returned flight, clear only success-safe form state, and clear the problem.
- On `key_reused` or `invalid_request`, show the API message and preserve fields.
- Double-click prevention may combine disabled-in-flight state and stable key reuse; stale UI locks must not prevent later user correction.
- If a prior answer was lost, retry without generating a new key so the server returns the original `201`.

### Rescheduling

- Capture the flight version visible when Reschedule is clicked.
- Send `{ version, departsAt }`.
- On success, replace the row with the returned flight and close its editor.
- On `stale_version`, replace the stale row with `error.flight`, show the problem, and close or reset the reschedule editor using the server's current version.
- On `flight_cancelled`, replace the row with the returned cancellation if provided and show why.
- On `aircraft_busy`, show the API message and the blocking flight to the dispatcher without overwriting local data.
- On invalid date or network failure, preserve the entered new departure and show an alert.

### Cancelling

- Send the row's current version and `status: "cancelled"` immediately.
- Use stale-version handling to avoid overwriting a colleague's change.
- On success replace the row with the returned cancelled flight.

## 8. Live updates (Part C, optional)

Choose Server-Sent Events for the simplest Express/React fit:

- Add `GET /api/flights/events` using `text/event-stream`, before `/:id` routes to avoid route shadowing.
- Keep in-memory subscribers; on successful mutation broadcast the full latest flight list or the changed flight.
- Set heartbeat comments and disable proxy buffering if needed.
- On the board, open `EventSource('/api/flights/events')`, replace flight state from complete snapshots, and reconnect automatically.
- Add periodic polling fallback and an SSE reconnect interval because an open board must catch up after server restart.
- Make the UI robust if EventSource is unavailable or HTTP fetch fails.
- Target 2-second propagation and 5-second restart catch-up.

Treat this as lower priority than Part A/B. A well-tested polling fallback can meet the required catch-up if SSE integration proves brittle.

## 9. Verification plan

### Public tests

- Run the public API test for basic booking and turnaround conflict.
- Run the public board test for initial rows and booking.
- Add focused API tests for:
  - exact 45-minute turnaround success and overlap failure;
  - repeat booking with same key/same body and key reuse mismatch;
  - stale PATCH version;
  - cancellation and subsequent change refusal;
  - not-found, malformed request, unknown aircraft/airport, same origin/destination;
  - 20 concurrent bookings and 80 concurrent crash/idempotency scenarios.

### Board tests

- Verify accessible names and role relationships.
- Verify earliest sorting, airport filtering, status display, and UTC formatting.
- Verify successful own booking/reschedule/cancellation updates.
- Verify form retention after refused booking.
- Verify double-click and lost-answer retry use one key.
- Verify stale reschedule replaces the stale row with the colleague's latest flight and shows an alert.

### Final checks

- Run targeted tests, `npm test`, and `npm run typecheck`.
- Restart a server and verify retained data and repeatable idempotency.
- Test live updates only after required paths pass.

## 10. Implementation sequence

1. Implement and verify the SQLite schema and `Flight`/idempotency persistence.
2. Implement API validation, transaction helpers, and error responses.
3. Implement GET/POST/PATCH in that order.
4. Add API tests and run targeted API verification.
5. Implement FlightBoard data loading and accessible flight table.
6. Implement booking form and mutation handling.
7. Implement reschedule/cancel interactions and stale-version alert behavior.
8. Add board tests and run the board suite.
9. Implement CSS/accessibility refinements only where needed.
10. Implement Part C SSE/poll fallback, then verify live and restart catch-up.
