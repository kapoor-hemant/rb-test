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
- primary key for the stable text `id`

Add only the necessary primary keys/uniqueness constraints and one index on aircraft plus departure time. Keep the schema deliberately small: no triggers, event log, or separate scheduling infrastructure.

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

1. Validate the request body shape and allowed change fields. Validate any supplied departure's format early enough to honor the assessment's `invalid_request` precedence.
2. Begin a transaction and read the current flight inside it.
3. Return `404 not_found` when it does not exist.
4. Compare the submitted version with the current version; return `409 stale_version` with the current flight when it differs.
5. If the version matches, return `409 flight_cancelled` when it is already cancelled.
6. For reschedules, validate route-derived arrival and check aircraft availability against the transaction's current scheduled flights.
7. Update atomically, incrementing version exactly once.
8. For a schedule conflict, return `409 aircraft_busy` with the blocking flight.

The version check, state-dependent decisions, and update must be in the same serialized transaction. The assessment's explicit precedence is authoritative: if a flight is cancelled and the submitted version is stale, return `409 stale_version` with the current flight; return `flight_cancelled` only when the submitted version matches. The assessment also puts malformed `invalid_request` first, so malformed shape/value handling must preserve that contract.

## 5. Aircraft turnaround algorithm

Represent each flight's aircraft occupancy as the half-open interval `[departure, arrival + 45 minutes)`. A candidate conflicts with another scheduled flight iff:

`candidateStart < existingEnd && existingStart < candidateEnd`

The end is exclusive, so a gap of exactly 45 minutes is allowed; a gap of 44 minutes or overlapping flights conflicts. Ignore cancelled flights and exclude the flight being rescheduled. This single interval test covers conflicts both before and after the candidate. Select the blocking flight deterministically (earliest departure, then stable ID).

Use `flightMinutes()` from `shared/fleet.ts` to calculate each arrival. Cancelled flights remain in persistence but do not occupy the aircraft.

## 6. Concurrency and crash correctness

- All mutation reads that affect decisions, validation depending on current database state, and writes use `Database.transaction()`, whose serialized `BEGIN IMMEDIATE` behavior prevents lost updates.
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
- Format returned ISO timestamps as UTC `YYYY-MM-DD HH:mm`, never using local timezone display conversion.
- Interpret `datetime-local` component values as UTC explicitly when constructing the API ISO timestamp; do not call `new Date(value).toISOString()` on a local-time value because that applies the machine's timezone.
- Airport filter shows a flight only if origin or destination equals the selected airport.
- Render the booking form with `<form aria-label="Book a flight">`, plain labeled `<select>/<input>/<button>` controls, and a Book button.
- Registration options use `RB-101` style labels while values use aircraft IDs.
- Airport options contain IATA codes in their accessible names.
- Render cancel and reschedule controls in the corresponding scheduled row.
- Show reschedule input and Save button only after that row’s Reschedule button is activated.
- Use one `<div role="alert">` or equivalent problem region, clearing it after a successful mutation or a valid retry context.

### Booking

- Keep every entered value in component state across API failures.
- Generate one idempotency key per logical booking attempt.
- Keep the key stable during double-clicks, busy refusals, and network retries; do not create a fresh key for a timeout.
- If the user changes booking details after a failed attempt, treat that as a new logical request and generate a new key.
- Disable Book while the request is actively pending, while retaining the stable key as the correctness mechanism.
- On success, add or replace the returned flight, clear only success-safe form state, and clear the problem.
- After success, clear the form and prepare a fresh key for the next booking.
- On `key_reused`, `invalid_request`, or `aircraft_busy`, show the API message and preserve fields.
- If a prior answer was lost, retry with the original key so the server returns the original booking, even if it has since been changed or cancelled.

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

Choose Server-Sent Events for the simplest Express/React fit, only after required Parts A and B pass their gates:

- Add `GET /api/flights/events` using `text/event-stream`, before `/:id` routes to avoid route shadowing.
- Keep in-memory subscribers; notify clients about the changed flight only after the database transaction commits.
- Set heartbeat comments and disable proxy buffering if needed.
- On the board, open `EventSource('/api/flights/events')`; notifications trigger an authoritative `GET /api/flights` rather than carrying a potentially stale full snapshot.
- Fetch the authoritative list when an EventSource connection opens/reopens; SSE does not replay missed updates by itself.
- Add periodic polling fallback to ensure an open board catches up after server restart.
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
  - a cancelled flight with a stale submitted version returns `stale_version` and the current flight;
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

## 10. Gated implementation sequence

Do not advance because code appears complete; advance only after the phase's stated checks pass.

1. **Schema and persistence:** implement minimal restart-safe flights/idempotency tables. Gate: server starts repeatedly with schema applied.
2. **Scheduling helper:** implement half-open occupancy intervals and deterministic conflict selection. Gate: tests prove 45-minute gap allowed, 44-minute gap rejected, overlap rejected, cancelled ignored, and self excluded on reschedule.
3. **GET:** return all records, including cancelled, ordered by departure and stable tie-breaker. Gate: endpoint ordering and shape tests pass.
4. **POST:** validate, check availability, and persist flight plus idempotency mapping atomically. Gate: same-key repeat returns original; key mismatch returns `key_reused`; refused request does not consume key; simultaneous requests preserve invariant.
5. **PATCH:** implement request validation, transaction-current reads, precedence, stale-version handling, cancellation, and schedule checks. Gate: tests cover stale version, cancellation, conflict, not-found, malformed requests, and concurrent updates.
6. **API verification:** run focused API tests including 20 simultaneous requests and 80 bookings with crash/restart retries. Gate: required API scenarios pass and typecheck passes before UI work.
7. **Board data/table/filter:** load authoritative flights, accessible table, UTC presentation, map selection filter. Gate: initial load, sort, filter, and accessible names pass.
8. **Booking:** implement UTC-safe datetime conversion, stable idempotency key lifecycle, pending-button disable, field retention, and success reset. Gate: success, refusal, double-click, lost-answer retry, and changed-details/new-key tests pass.
9. **Reschedule/cancel:** capture version, submit conditional changes, reconcile stale response using server's current flight, and preserve/report errors. Gate: successful own changes and stale colleague-change tests pass.
10. **UI verification:** run board tests, public tests, and typecheck. Gate: all required Part B interaction checks pass.
11. **Optional live updates:** add post-commit SSE notifications and authoritative refresh on event/reconnect, with polling fallback. Gate: colleague changes propagate within 2 seconds and restart catch-up within 5 seconds.

At the API design checkpoint, explain the transaction boundary, occupancy interval, error precedence, idempotency atomicity, and boundary cases before proceeding from scheduling helper/schema into endpoint implementation.
