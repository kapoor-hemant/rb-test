# Dispatch Board: Step-by-Step Implementation Guide

This guide starts from the original `main` branch and reconstructs the dispatch board sequentially. It uses the assessment in `instruction.md` as the source of truth.

The Part A and Part B work is required. Part C is optional and should not displace correctness in A or B. Keep the implementation simple and within the assessment's three-hour cap.

## Phase 0: Repository orientation

### Project structure

- `client/` contains the React board and browser utilities.
- `server/` contains the Express API, SQLite schema integration, and scheduling helper.
- `shared/` contains provided flight, airport, aircraft, and route-duration types.
- `tests/` contains Vitest API and board tests plus focused utility tests.
- `data/` is local SQLite runtime storage and must not be committed.
- `instruction.md` is the authoritative assessment ask.

### Provided files

Do not modify these provided files:

- `instruction.md`
- `shared/types.ts`
- `shared/fleet.ts`
- `server/database.ts`
- `server/index.ts`
- `client/AirportMap.tsx`
- `client/main.tsx`
- `tests/support/server.ts`
- `tests/support/board.tsx`

The supplied database wrapper is especially important:

- `openDatabase(file, schema)` opens SQLite and executes the schema.
- `db.all()` and `db.run()` execute queued SQL statements.
- `db.transaction(work)` runs `work(tx)` inside a serialized `BEGIN IMMEDIATE` transaction.
- Statements inside `work()` must use the `tx` argument, not `db.all()` or `db.run()`.
- The transaction commits when `work()` resolves and rolls back when it rejects.
- The transaction serializes mutations, preventing two concurrent requests from both choosing the same aircraft time.

### Environment setup

The project requires Node.js 22.9 or newer.

```text
npm install
npm run dev
```

`npm run dev` starts:

- The Express server on port 3001 by default.
- The Vite board on port 5173.

Useful commands:

```text
npm run typecheck
npm test
npm test -- --run tests/api.test.ts
npm test -- --run tests/board.test.ts
npm test -- --run tests/liveUpdates.test.tsx
```

For a board timezone test:

```text
$env:TZ='America/Toronto'
npm test -- --run tests/board.test.ts
```

To reset the local database, stop the server and remove the contents of `data/`, especially local runtime database and sidecar files. Restart the server after changing `server/schema.sql`; the server executes that schema during startup.

---

# Phase A: Required flights API

Stop and run API tests after each phase gate below.

## A1: Create restart-safe persistence

Edit `server/schema.sql`.

Create an `IF NOT EXISTS` `flights` table with:

- `id` text primary key
- `aircraft_id`
- `origin_id`
- `destination_id`
- `departs_at`
- `arrives_at`
- `status`
- `version`

Use a status constraint for `scheduled` or `cancelled`. Add an index on aircraft and departure time.

Create an `IF NOT EXISTS` `idempotency_keys` table with:

- `key` text primary key
- `request_body`
- `flight_id`

The idempotency table is durable, unlike an in-memory key map. It also gives the server a permanent answer to a repeated request after restart.

Keep the schema small. Do not add triggers, repositories, queues, event sourcing, or a second database.

## A2: Implement scheduling intervals

Create `server/scheduling.ts`.

For every scheduled flight:

- `start = Date.parse(flight.departsAt)`
- `end = Date.parse(flight.arrivesAt) + 45 * 60_000`

Treat that as the half-open interval `[start, end)`.

Two flights conflict when:

```text
candidateStart < existingEnd &&
existingStart < candidateEnd
```

This means:

- Exactly 45 minutes after one flight arrives is allowed.
- 44 minutes is not allowed.
- Overlapping flights are rejected.
- Cancelled flights are ignored.
- The flight currently being rescheduled is excluded.
- Only flights with the same aircraft are compared.

Use `flightMinutes()` from `shared/fleet.ts` to calculate arrival for a route.

### A2 phase gate

Add or run focused tests for:

- 45-minute boundary accepted
- 44-minute boundary rejected
- overlap before and after an existing flight
- cancelled flights ignored
- reschedule excludes itself

Do not move to the API endpoint implementation if these boundaries fail.

## A3: Implement GET `/api/flights`

In `server/flights.ts`:

1. Read every row from `flights`, including cancelled flights.
2. Convert column names to the provided `Flight` shape.
3. Sort by ISO departure string ascending.
4. Use `id` as a deterministic tie-breaker.
5. Return HTTP 200 with `Flight[]`.

Do not return database row names or extra internal fields.

## A4: Implement POST `/api/flights`

Accept `FlightRequest` with exactly:

- `aircraftId`
- `originId`
- `destinationId`
- `departsAt`

Validate in this order:

1. Require a nonblank `Idempotency-Key`.
2. Require valid JSON with exactly the expected fields.
3. Require a canonical UTC ISO timestamp matching `Date.toISOString()` format.
4. Require known aircraft and airport IDs.
5. Require origin and destination to differ.

A malformed or missing value returns `400 invalid_request`.

Inside one `db.transaction()`:

1. Trim or preserve the key according to the implementation's explicit policy. The current implementation preserves meaningful header text and rejects whitespace-only keys.
2. Look up the key before schedule availability.
3. If the key exists:
   - Same canonical body: return the original flight with 201.
   - Different body: return 422 `key_reused`.
4. If the key is new:
   - Read scheduled flights for that aircraft.
   - Calculate the candidate arrival.
   - Find the deterministic blocking flight.
   - On conflict, return 409 `aircraft_busy` and the blocking flight.
   - Otherwise insert the flight and idempotency record together.

The key lookup is first because a lost HTTP response retry must return the flight that the same key already created. Running the availability check first could falsely report the retry itself as conflicting.

The flight insert and idempotency insert must occur in the same transaction. A refused POST must not insert or consume the key.

### A4 phase gate

Test:

- Same key and same body returns 201 with the same flight ID.
- Same key and different body returns 422.
- Refused key remains reusable after the blocker is cancelled.
- Concurrent overlapping bookings allow exactly the expected success count.
- The final database has no duplicate or overlapping flight.

## A5: Implement PATCH `/api/flights/:id`

Validate before database state checks:

- `version` must be a positive safe integer.
- Exactly one change is allowed: `departsAt` or `status: "cancelled"`.
- Reject extra fields and malformed UTC values.

Inside one `db.transaction()`:

1. Fetch the current flight.
2. Return 404 `not_found` if absent.
3. If submitted version differs, return 409 `stale_version` with the current flight.
4. If the version matches and the flight is cancelled, return 409 `flight_cancelled`.
5. For rescheduling, calculate the new arrival from the unchanged route.
6. Recheck the aircraft's current scheduled flights.
7. Exclude the rescheduled flight itself.
8. If blocked, return 409 `aircraft_busy` with the blocking flight.
9. Otherwise update departure/arrival and increment version once.

Cancellation changes status to `cancelled` and increments version once. Cancelled flights remain in GET and release their occupancy.

Follow the assessment error precedence:

1. `400 invalid_request`
2. `404 not_found`
3. `409 stale_version`
4. `409 flight_cancelled`
5. `409 aircraft_busy`

The implementation may return only the fields specified by `ErrorBody`.

### A5 phase gate

Test stale/cancelled precedence explicitly. A stale submitted version on a cancelled flight is `stale_version`; a matching version is `flight_cancelled`.

## A6: Concurrency and crash recovery

Use the supplied SQLite WAL database and transactions:

- Mutations cannot decide availability or version outside a transaction.
- Two concurrent POST or PATCH operations are serialized.
- A crash after a commit preserves the flight and idempotency row.
- A crash before commit rolls back transaction state.
- An ambiguous HTTP response can be retried with the original key and body.

The crash test should:

1. Start 80 distinct valid requests with unique keys.
2. Spread bookings across all four aircraft and sufficiently separated times.
3. Wait for at least one confirmed 201 response.
4. Confirm other original requests remain outstanding.
5. Send SIGKILL while requests are in flight.
6. Await original outcomes.
7. Restart with the same database.
8. Retry all 80 original keys and bodies.
9. Verify 80 logical flights exist exactly once.
10. Verify successful original responses retain their flight IDs.
11. Verify no occupied intervals overlap.

Do not rely only on a fixed sleep or a GET request as proof that a transaction committed.

### A6 API gate

Run:

```text
npm test -- --run tests/api.test.ts
npm run typecheck
```

Do not move to the frontend until these API tests pass.

---

# Phase B: Required React board

## B1: Separate pure utilities

Create `client/flightBoardUtils.ts`.

Keep these functions pure:

- `isFlight`
- `isErrorBody`
- `mergeFlight`
- `utcDeparture`
- `datetimeLocalAsUtc`

Runtime guards must reject:

- `null`, arrays, primitives, and incomplete objects.
- Invalid flight versions.
- Unsupported status values.
- Unsupported error codes.
- A malformed nested `error.flight`.

`datetimeLocalAsUtc()` must use `Date.UTC()` component construction and validate calendar components. Do not use `new Date(value).toISOString()` for a UTC-labelled `datetime-local` value.

`mergeFlight()` must:

- Insert a missing flight.
- Reject an incoming version lower than the local version.
- Accept equal or newer versions.
- Sort by departure and stable ID.

## B2: Separate HTTP handling

Create `client/flightsApi.ts`.

It should only:

- Call `fetch`.
- Parse JSON when available.
- Parse text or JSON for non-JSON content where practical.
- Return `{ status, body }`.
- Translate network failure to a readable dispatch-server connection error.

Do not put React state or a generic HTTP framework in this module.

## B3: Create the flight table module

Create `client/FlightTable.tsx`.

Pass explicit props for:

- Flights
- Editing state
- Reschedule pending IDs
- Cancellation pending IDs
- Start editing, departure change, save, and cancel callbacks

It should render exactly:

- Table with accessible name `Flights`
- Registration, origin, destination, UTC departure, and status
- `Reschedule` and `Cancel flight` for scheduled rows
- `New departure (UTC)` and `Save` in the active editor
- Per-flight pending presentation

Do not make API calls or database decisions inside this component.

## B4: Build the board container

Keep orchestration in `client/FlightBoard.tsx`:

- Load flights on mount.
- Store the airport selection.
- Store booking form values.
- Store `EditingFlight | null`.
- Store independent reschedule and cancellation pending sets.
- Execute booking, reschedule, cancellation, and refresh lifecycle.

Use plain `<select>`, `<input>`, `<button>`, `<form>`, and `<table>`.

Accessible names must remain:

- Form: `Book a flight`
- Table: `Flights`
- Controls: `Aircraft`, `From`, `To`, `Departure (UTC)`, `Book`
- Reschedule row control: `Reschedule`
- Cancel row control: `Cancel flight`
- Editor: `New departure (UTC)` and `Save`
- Problems: `role="alert"`

## B5: Implement booking idempotency

- Generate a key for one logical booking attempt.
- Reuse it for same-body double-click and lost-response retries.
- Disable pending booking fields and the Book button.
- Do not use disabling as the server-side guarantee.
- If any booking field changes after failure, generate a new key.
- On success:
  - Merge the returned flight.
  - Clear the date field.
  - Clear mutation error.
  - Retire the attempt key.
- On refusal:
  - Preserve aircraft, origin, destination, and date.
  - Show the server message in the alert.
  - Keep the key so a correction that does not change the body can retry safely.

## B6: Implement reschedule and cancel

Capture a reschedule editor object containing:

- Flight ID
- Captured flight version
- New departure value

Submit the captured version. After success, merge the returned flight and clear editing.

On stale version:

- Merge `error.flight`.
- Show the existing alert.
- Clear or reset stale editing state.

Disable Save and both action controls only for that flight while it is pending. Keep other flights interactive.

Cancel immediately without confirmation. Cancellation is successful only from the server's current version and updates the row to cancelled.

## B7: Airport filtering and stale response protection

- Selecting an airport shows rows whose origin or destination equals that airport.
- Selecting the same airport again deselects it.
- The map and table use the same selected-airport state.
- The list remains earliest-departure-first.
- Keep cancelled flights visible.

Preserve `refreshSequenceRef` and `mutationRevisionRef` so an older GET cannot overwrite a newer mutation response.

## B7 phase gate

Run:

```text
npm test -- --run tests/board.test.ts
npm run typecheck
```

Do not move to Part C until board roles, UTC, booking, reschedule, cancel, filtering, and stale/error behavior pass.

---

# Phase C: Optional live updates

## C1: SSE lifecycle

On mount:

1. Perform one initial authoritative GET.
2. Construct `EventSource('/api/flights/events')`.
3. Do not start periodic polling while SSE is healthy.

When SSE sends `onmessage`:

- Call `refreshFlights()`.
- Treat the notification only as a hint.
- Fetch the authoritative GET list for actual state.

When `onopen` occurs:

- Stop fallback polling.
- Refresh once.

When `onerror` occurs:

- Refresh once.
- Start one-second fallback polling if none is active.

If `EventSource` is unavailable or construction fails:

- Start the one-second polling fallback.

On unmount:

- Close EventSource.
- Clear the polling interval.

Do not create duplicate polling intervals. Stop them on reconnect and clear them on unmount.

## C2: Server notifications

Server mutations should notify subscribers only after the database transaction is committed. SSE payloads are refresh hints, not flight data.

## C3: Live-update verification

Test:

- Initial GET.
- SSE connected with no repeated polling.
- SSE message refresh.
- SSE error fallback.
- SSE reconnect cleanup and refresh.
- Missing EventSource fallback.
- Colleague booking/reschedule/cancel propagation.
- Server restart catch-up within five seconds.
- Component unmount cleanup.

Run `tests/liveUpdates.test.tsx` and the board integration suite.

Part C is optional. If timing is limited, retain polling and stop before spending more time on it than Parts A and B need.

---

# Final verification

Run the exact commands after the final source and test changes:

```text
npm run typecheck
npm test -- --run tests/api.test.ts
npm test -- --run tests/board.test.ts
npm test -- --run tests/liveUpdates.test.tsx
npm test
```

Run the board suite in a non-UTC timezone when the environment supports it:

```text
$env:TZ='America/Toronto'
npm test -- --run tests/board.test.ts
```

If the timezone command is unavailable, document that limitation instead of reporting the test as passing.

## Acceptance checklist

### Part A

- [ ] GET returns all flights, sorted deterministically.
- [ ] POST validates every malformed, unknown, and same-airport case.
- [ ] Same key and body returns 201 with the original flight.
- [ ] Different body under the same key returns 422.
- [ ] Refused bookings do not consume keys.
- [ ] Concurrent bookings preserve aircraft occupancy.
- [ ] PATCH precedence and version locking are correct.
- [ ] Exact 45 minutes is allowed and 44 minutes is rejected.
- [ ] Cancelled flights do not occupy aircraft.
- [ ] Crash/restart idempotency is proven.

### Part B

- [ ] Screen-reader names and roles match `instruction.md`.
- [ ] Airport filtering works.
- [ ] Own mutations update locally.
- [ ] Booking errors preserve form values.
- [ ] Lost booking answers retry one logical booking.
- [ ] Stale reschedules reconcile latest server state.
- [ ] Pending states are isolated by flight.
- [ ] UTC display and submission are timezone independent.

### Part C

- [ ] SSE is a notification hint.
- [ ] GET remains authoritative.
- [ ] Polling starts on SSE failure or missing EventSource.
- [ ] Polling stops on successful reconnect.
- [ ] Unmount cleans SSE and polling.
- [ ] Restart catch-up is verified when time permits.

Do not add dependencies or infrastructure that does not directly improve these requirements.
