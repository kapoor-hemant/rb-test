# Dispatch Board: Step-by-Step Implementation Guide

This guide starts from the provided `main` branch and recreates the approved implementation Parts A, B, and C sequentially.

## Phase 0: Start and understand

1. Work on a feature branch.
2. Read `instruction.md` completely.
3. Do not modify `shared/`, `server/database.ts`, `server/index.ts`, `client/AirportMap.tsx`, `client/main.tsx`, or `tests/support/`.
4. Use Node 22.9 or newer.
5. Keep existing dependencies unless a task requires no new package.

## Phase A1: Database schema

1. Update `server/schema.sql` with `CREATE TABLE IF NOT EXISTS flights`.
2. Store stable flight ID, aircraft, origin, destination, departure, arrival, status, and version.
3. Add an index on aircraft and departure.
4. Add `CREATE TABLE IF NOT EXISTS idempotency_keys` with key, canonical request body, and flight ID.
5. Use foreign-key-compatible primary keys and restart-safe SQL.
6. Run the server repeatedly to ensure the schema starts safely.

## Phase A2: Scheduling helper

1. Create `server/scheduling.ts`.
2. Convert flight departure and arrival into milliseconds.
3. Add 45 minutes to the arrival as the occupancy end.
4. Define overlap as:
   `candidateStart < existingEnd && existingStart < candidateEnd`.
5. Exclude the flight itself, cancelled flights, and different aircraft.
6. Return conflicts deterministically.

## Phase A3: GET endpoint

1. Implement `GET /api/flights`.
2. Read all rows, including cancelled.
3. Convert database column names to `Flight`.
4. Sort by departure and then ID.
5. Return HTTP 200 with the exact `Flight[]` shape.

## Phase A4: POST endpoint

1. Require a nonblank `Idempotency-Key`.
2. Validate an object with exactly `aircraftId`, `originId`, `destinationId`, `departsAt`.
3. Validate canonical UTC ISO text, known IDs, and different origin/destination.
4. Canonicalize only validated fields.
5. Inside `db.transaction()`:
   - Lookup the key first.
   - Return the existing flight as 201 for same body.
   - Return 422 for a different body.
   - Read scheduled flights for the aircraft.
   - Find an occupancy conflict.
   - Insert the flight and idempotency record together.
6. Notify SSE subscribers only after the transaction and HTTP success path.

## Phase A5: PATCH endpoint

1. Validate body shape before database lookup.
2. Require positive safe integer version.
3. Require exactly one of `departsAt` or `status: "cancelled"`.
4. In one transaction:
   - Fetch current flight.
   - Return 404 if missing.
   - Return stale 409 if version differs.
   - Return flight-cancelled 409 if matching version but cancelled.
   - Recheck scheduling for reschedule.
   - Increment version once for success.
5. Preserve the assessment error precedence.

## Phase A6: API verification

1. Add exact 45-minute and 44-minute tests.
2. Add idempotency same-key/same-body and key/different-body tests.
3. Add concurrent booking tests with exact success counts.
4. Add crash/restart tests.
5. Add stale/cancel/conflict/not-found/validation tests.
6. Run `npm test -- --run tests/api.test.ts`.

## Phase B1: Board utilities

1. Create `client/flightBoardUtils.ts`.
2. Move strict UTC conversion there.
3. Add `isFlight`, `isErrorBody`, `mergeFlight`, and `utcDeparture`.
4. Reject malformed nested data and positive-safe versions.
5. Sort merges by departure and ID.

## Phase B2: HTTP wrapper

1. Create `client/flightsApi.ts`.
2. Return `{ status, body }` and unknown body type.
3. Translate fetch failures to a readable dispatch-server error.
4. Handle missing, malformed JSON and non-JSON responses.

## Phase B3: Flight table module

1. Create `client/FlightTable.tsx`.
2. Render table name `Flights`.
3. Render registration, origin, destination, UTC departure, status, and actions.
4. Render `Reschedule`, `Cancel flight`, `New departure (UTC)`, and `Save`.
5. Accept pending sets and editing state as props.
6. Do not call APIs or access SQLite.

## Phase B4: Board container

1. Keep loading, form, error, editing, and pending state in `FlightBoard.tsx`.
2. Use one `EditingFlight | null` object.
3. Generate one idempotency key per unchanged logical booking attempt.
4. Generate a new key after booking fields change.
5. Lock only the booking fields while the booking is pending.
6. Lock reschedule/cancel controls only for the affected flight.
7. Update local state from successful responses and reconcile stale errors from `error.flight`.

## Phase B5: UTC and map behavior

1. Interpret `datetime-local` components with `Date.UTC()`.
2. Format returned UTC as `YYYY-MM-DD HH:mm`.
3. Pass the selected airport and filtered flight list to the map and table.
4. Deselecting the airport restores all flights.

## Phase B6: Board verification

1. Test accessible names and roles.
2. Test sorting, airport filtering, UTC, and all mutation success/error paths.
3. Test lost POST answers and stale reschedules/cancels.
4. Run `npm test -- --run tests/board.test.ts`.
5. Run the board suite under `TZ=America/Toronto`.

## Phase C: Live updates

1. Keep `/api/flights/events` as SSE.
2. Remove subscribers on response close.
3. Keep heartbeat cleanup on server close.
4. Notify subscribers only after successful mutation transactions.
5. On each notification or reconnect, GET the authoritative flight list.
6. Poll once per second as fallback.
7. Do not use SSE payloads as authoritative state.

## Final verification

Run exactly:

```text
npm run typecheck
npm test -- --run tests/api.test.ts
npm test -- --run tests/board.test.ts
npm test
```

For the timezone suite on Windows:

```text
$env:TZ='America/Toronto'
npm test -- --run tests/board.test.ts
```
