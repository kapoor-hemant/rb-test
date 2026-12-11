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

- Render a `<table aria-label="Flights">` with registration, origin, destination, UTC-formatted departure text, and status.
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

## 11. Final instruction.md alignment audit

This plan is derived directly from `instruction.md`; `instruction.md` remains untouched and authoritative. The implementation and verification must preserve the following explicit contracts:

### API contract

- `GET /api/flights` returns every flight, including cancelled flights, ordered by `departsAt` and then by stable ID.
- `POST /api/flights` requires a nonblank `Idempotency-Key`, canonicalizes the validated request fields, performs the key lookup and flight insert atomically, and returns the original successful flight on an identical retry.
- A different body under an already-used key returns `422 key_reused`.
- A refused POST or PATCH does not apply a flight or version change.
- The PATCH precedence follows the instruction table:
  1. malformed or missing allowed change values return `400 invalid_request`;
  2. unknown flight ID returns `404 not_found`;
  3. stale version returns `409 stale_version` with the current flight;
  4. a matching version on a cancelled flight returns `409 flight_cancelled`;
  5. reschedule conflicts return `409 aircraft_busy` with the blocking flight.
- PATCH changes are transaction-local and increment `version` exactly once on success.
- SQLite storage and idempotency persistence survive process restarts; no in-memory deduplicator is authoritative.

### Scheduling contract

- Occupancy is `[departure, arrival + 45 minutes)`.
- Exactly 45 minutes is allowed because the interval end is exclusive.
- 44 minutes or less is rejected.
- Cancelled flights and the flight currently being rescheduled do not participate.
- Conflict selection is deterministic by earliest conflicting departure and stable ID.

### Board contract

- The table is named `Flights` and contains registration, origin, destination, UTC departure text, status, and scheduled-row actions.
- The form is named `Book a flight`; its selects and controls use the screen-reader names required by the assessment.
- The airport map and flight table share the selected-airport filter.
- Every success is reconciled locally from the returned flight.
- Booking refuses retain form values and the logical attempt key.
- Double-click, lost-answer retry, and repeated same-body submission resolve to one booking.
- Stale reschedules refresh the row from `error.flight` and show an alert.
- Cancel is immediate and does not ask for confirmation.

### Live-update contract

- Live updates are optional and must not displace API or board correctness.
- The implementation may use SSE plus polling and must perform authoritative `GET /api/flights` refreshes.
- An open board must recover colleague changes within 2 seconds when the server is available and catch up within 5 seconds after restart.

## 12. Final verification record

Before handoff, verify and record:

- Public and focused API tests pass.
- Public and focused board tests pass.
- `npm run typecheck` passes.
- 20 simultaneous booking requests preserve the aircraft invariant.
- Repeated idempotency keys survive at least one process restart.
- 80 concurrent or repeated bookings remain confirmed exactly once after crash/restart simulation.
- Stale, cancelled, conflicting, malformed, unknown-flight, exact-boundary, and UTC cases pass.
- Hidden-test-style role and label queries pass.
- No code change modifies `instruction.md` or `shared/` provided files.

Current implementation record:

- `npm run typecheck` passes.
- After P0/P1 hardening, the complete suite passes 21 tests across the API and board suites.
- The suite covers exact turnaround boundaries, cancellation, stale PATCH precedence, key reuse and restart retries, airport filtering, successful cancel/reschedule, lost booking answers, and stale reschedule reconciliation.

## 13. Hardening plan for `hemant/test-rb`

`updated-plan.md` is the detailed review plan for this branch. This section records the work required now and keeps the plan ahead of implementation.

### P0 repository hygiene

- Ignore `data/`, `*.db-wal`, and `*.db-shm`.
- Stop local server/test processes before deleting live SQLite sidecars.
- Remove runtime database sidecars from the branch working tree and changed-file list.
- Remove `data/dispatch.db` from Git tracking as well as ignoring the `data/` directory.
- Do not alter `instruction.md`, `shared/`, `server/database.ts`, or `server/index.ts`.

### P0 concurrency hardening

- Replace the weak “at least one success” 20-request assertion with exactly one success for the overlapping fixed fixture.
- Assert GET contains exactly one scheduled flight for that fixture.
- Add a genuine 80-request kill-during-load test using `startServer().kill()` while requests remain in flight.
- Treat only responses confirmed before/after restart as confirmed; ambiguous requests must be retried with the original idempotency key and must not duplicate a flight.
- Add mixed POST/PATCH/cancel/stale traffic and independently validate aircraft occupancy intervals after the batch settles.

### P0 idempotency hardening

- Preserve the existing atomic key lookup plus flight insert transaction.
- Retain the key for refused bookings.
- Replace the weak retry test with: reserve a blocking flight, submit and refuse a new flight with a key, cancel the blocker, retry exactly the same key and body, and require `201`.
- Decide and document key normalization: preserve meaningful nonblank keys exactly, or consistently trim and test whitespace behavior. Do not silently conflate “key-1” and “ key-1 ” without an explicit test.

### P1 board hardening

- Prove refused booking retains aircraft, origin, destination, and UTC departure values.
- Prove the retained values can be corrected and submitted successfully.
- Prove UTC submission is independent of browser timezone.
- Prove successful actions clear a previous alert.
- Prove stale cancellation reconciles current server state.
- Prove earliest-departure sorting, including deterministic behavior for equal departures.
- Optionally coalesce or sequence overlapping GET refreshes so a slow older response cannot overwrite newer state.

### P1 mixed and live-update verification

- Mix successful bookings, reschedules, cancels, conflicts, and stale versions, then independently verify no same-aircraft occupancy overlap remains.
- Retain SSE plus 1-second polling; SSE remains a hint and GET remains authoritative.
- Verify colleague updates and restart catch-up only after A/B tests are stable.

## 14. Implementation gate

Advance only after each gate has an assertion that proves the requirement:

1. Repository hygiene: no runtime SQLite files in the PR and ignore rules cover `data/` plus sidecars.
2. Concurrency: exact 20-request success count and exactly one persisted flight.
3. Crash: actual server kill occurs while 80 requests are in flight; restart retains confirmed state and deduplicates retries.
4. Refused key: same key succeeds only after the blocker is removed.
5. Board: retention/correction, UTC, sorting, successful-alert clearing, and stale cancellation are demonstrated.
6. Mixed updates: independent occupancy validation passes.
7. Final: `npm run typecheck` and `npm test` pass after the latest source/test change.

## 13. Re-evaluation addendum

The first implementation pass is complete, but the final assessment gate requires stronger proof around the contract boundaries that public tests do not cover.

### Missing or expanded verification gates

- Add a complete API error-precedence matrix:
  - missing key plus malformed body resolves as `invalid_request`;
  - malformed PATCH shape and malformed departure resolve as `invalid_request`;
  - unknown flight ID resolves before version/cancellation checks;
  - stale version resolves before `flight_cancelled`;
  - matching version plus cancellation resolves as `flight_cancelled`;
  - reschedule conflict returns a real blocking flight.
- Add mixed simultaneous POST/PATCH traffic. The 20-request gate must include different aircraft and different successful/conflict outcomes, not just overlapping copies of one booking.
- Add a direct lost-answer retry test for PATCH where the retry must not increment or apply the change twice.
- Add crash tests that kill the process during and after transactions, then verify confirmed state and identical idempotent retries.
- Add board tests for:
  - earliest departure ordering;
  - map airport filter and deselection;
  - booking error retention and correction;
  - immediate cancel without confirmation;
  - successful reschedule;
  - stale cancellation/reschedule reconciliation;
  - empty/absent alert after successful actions.
- Add live-update tests for colleague POST/PATCH/cancel propagation and reconnect catch-up after server restart.

### Implementation hardening findings

- Keep strict UTC ISO validation on API boundaries.
- Keep the supplied database transaction as the only mutation lock.
- Do not add an in-memory idempotency authority or rely on SSE delivery for correctness.
- Do not let transient polling/network failures permanently hide a later successful server refresh or mutation alert:
  - polling `GET` success should remain quiet unless it is replacing a server-reachability problem;
  - successful mutation responses should clear the problem region.
- The final UI should use exact accessible role and label names without extra accessible text on plain controls.
- The final plan/implementation may add tests and small helpers, but must not change `instruction.md` or any file listed as provided unless explicitly necessary for integration.

---

# Final steps

# Dispatch Board: Final Implementation and Verification

## 1. Implementation decisions

- **Source of truth:** `instruction.md` remains unchanged.
- **Database:** SQLite through `server/database.ts`, with restart-safe `flights` and `idempotency_keys` tables.
- **Mutations:** reads affecting a decision, the decision, and the write run in one `Database.transaction()`.
- **Aircraft scheduling:** each flight occupies `[departure, arrival + 45 minutes)`. Conflict is:
  `candidateStart < existingEnd && existingStart < candidateEnd`.
  Exactly 45 minutes is allowed; cancelled flights and the flight being rescheduled are excluded.
- **Idempotency:** the key lookup precedes scheduling for POST. Same key and body return 201 with the original flight; a different body returns 422; refused bookings do not persist the key.
- **Optimistic concurrency:** PATCH requires the captured version. Stale versions return the current flight. Cancellation increments the version once and removes the flight from future occupancy.
- **Board:** React displays server-authoritative flights, explicitly converts `datetime-local` values to UTC, retains failed form values, captures reschedule versions, and reconciles stale responses.
- **Live updates:** SSE sends refresh hints after committed mutations. One-second polling and a refresh-sequence guard fetch authoritative GET state. Polling remains the recovery fallback.
- **Repository hygiene:** `data/` and SQLite WAL/SHM files are ignored; runtime database files are not tracked.

## 2. Verified implementation

- GET returns scheduled and cancelled flights in deterministic departure/ID order.
- POST validates shape, UTC ISO format, aircraft, airports, origin/destination, key reuse, and occupancy.
- POST persists the flight and idempotency record atomically.
- PATCH preserves invalid, not-found, stale, cancelled, and busy error precedence.
- Board roles and labels match the assessment, with airport filtering, UTC display, immediate mutation updates, form retention, reschedule, cancel, and stale reconciliation.
- SSE subscribers are removed on response close.
- The 20-request fixture asserts exactly one success and exactly one persisted scheduled flight.
- The refused-key test cancels the blocker, then retries the exact key and body successfully.
- Mixed concurrent mutation tests verify no remaining same-aircraft occupancy overlap.

## 3. Verification results

### Commands

- `npm run typecheck`
- `npm test -- --run tests/api.test.ts`
- `npm test -- --run tests/board.test.ts`
- `npm test`

### Actual results

Record results only after running the final branch state:

- `npm run typecheck`: passes.
- Targeted API suite: pass 13 API tests.
- Targeted board suite: pass 11 board tests.
- Full suite: pass 24 tests.

The 80-request crash test kills in-flight fetches and retries every original key and body after restart.

The UTC timezone test runs under the Vitest `America/Toronto` environment and verifies exact UTC ISO submission.

The live-update suite includes polling-based colleague-change and server-restart catch-up tests. SSE remains the notification hint, with polling as the recovery mechanism.

## 4. Known limitations and remaining work

- Remove `updated-plan.md` from the final PR.

## 5. Final PR boundary

Do not modify:

- `instruction.md`
- `shared/`
- `server/database.ts`
- `server/index.ts`
- `client/AirportMap.tsx`
- `client/main.tsx`
- provided test support files

Do not include:

- `data/`
- `updated-plan.md`
- SQLite main databases
- WAL or SHM sidecars

## 6. Final implementation order

1. **Crash test correction:** create a single logical booking under one idempotency key, launch repeated requests, wait until GET proves one database commit, SIGKILL during the workload, restart, and retry the original key/body repeatedly. This is the required ambiguous-response proof.
2. **GET/mutation race:** prevent an older authoritative refresh from overwriting a newer successful or reconciled mutation response.
3. **A/B verification:** run targeted API and board suites, then the full suite and typecheck.
4. **Part C integration:** add a polling colleague-change test and a server-restart catch-up test; SSE remains a hint because polling is the recovery fallback.

## 7. Remaining verification

- The crash test must prove at least one committed flight before SIGKILL, then prove every retry of the original key returns that same flight ID.
- GET refreshes capture a mutation revision and do not apply stale state after a newer mutation.
- A colleague booking appears on an open board through SSE/polling within 2 seconds.
- After SIGKILL/restart, an open board sees a post-restart booking within 5 seconds.
