# Dispatch Board: Final Review and Hardening Plan

## Purpose

Bring the current implementation on `hemant/test-rb` to a defensible, assessment-ready state without replacing sound code or adding unnecessary architecture.

**Source of truth:** `instruction.md` on this branch. Do not modify it. The assessment requires Parts A (API) and B (board); Part C (live updates) is optional and must not displace correctness in A or B. The total assessment time is capped at three hours, so prefer focused fixes and high-value tests over speculative production infrastructure.

## 1. Current implementation: retain these decisions

The current design is fundamentally appropriate for this assessment. Keep it unless a test demonstrates a defect.

- **SQLite is the source of truth.** Use the supplied `Database` abstraction and its `transaction()` method. Do not modify `server/database.ts` or create another database connection.
- **One transaction per mutation.** Perform reads that influence a decision, the decision itself, and the write in the same transaction. The supplied transaction serializes work and uses `BEGIN IMMEDIATE`.
- **Persisted idempotency.** Store the normalized request body and resulting flight ID in SQLite in the same transaction as the flight insert. Do not make an in-memory map authoritative.
- **Optimistic concurrency.** Use the version the dispatcher saw. Return `stale_version` with the current flight instead of overwriting another dispatcher's update.
- **Half-open occupancy intervals.** A flight occupies `[departure, arrival + 45 minutes)`. The exclusive end means exactly 45 minutes is allowed.
- **Small schema.** Keep the flights table, idempotency table, and useful aircraft/departure index. Do not add triggers, event sourcing, a queue, a scheduling service, or a second locking mechanism.
- **UTC at the API boundary.** Store and return the required `Date.toISOString()` format. Interpret the board's `datetime-local` values as UTC explicitly.
- **Local state after mutations.** Use the returned flight to update the board without a full-page reload.
- **SSE plus polling, if already stable.** Notifications are hints to refresh authoritative API state, not the source of truth. Polling provides recovery if an SSE notification is missed.

## 2. Immediate repository hygiene (P0)

The current PR lists `data/dispatch.db-shm` and `data/dispatch.db-wal` as changed files. These are SQLite WAL-mode runtime files, not application source. They should not be included in the assessment PR.

1. Remove the tracked `data/dispatch.db-shm` and `data/dispatch.db-wal` files from the branch.
2. Update `.gitignore` to ignore the local database directory and SQLite sidecars, for example:
   - `data/`
   - `*.db-wal`
   - `*.db-shm`
3. Do not delete or alter the provided database implementation. Do not commit a local test database.
4. Confirm the PR changed-file list contains only intended source, test, plan, and ignore files. `instruction.md` and all `shared/` files must remain untouched.

Why: these files are generated from running the app and can contain local state. WAL mode uses a separate `-wal` file for committed changes not yet checkpointed into the main database; the `-shm` file is coordination/index state. Treat them as runtime artifacts, not source-controlled fixtures.

## 3. API correctness review (P0)

Review `server/flights.ts` and `server/scheduling.ts` against the exact assessment contract. Preserve the current structure where it is correct.

### 3.1 GET `/api/flights`

- Return every flight, including cancelled flights.
- Return the exact `Flight` shape, not database column names or extra internal fields.
- Sort by departure ascending, then stable ID as a deterministic tie-breaker.
- Confirm cancelled flights remain visible in the response but are excluded from scheduling conflicts.

### 3.2 POST `/api/flights`

Validate the request before any mutation:

- Require a nonblank `Idempotency-Key`.
- Require an object with exactly the expected fields: `aircraftId`, `originId`, `destinationId`, `departsAt`.
- Require known aircraft and airport IDs.
- Require different origin and destination.
- Require a valid canonical UTC ISO string equivalent to `Date.toISOString()`.
- Canonicalize the body from validated fields in a fixed property order. Do not compare raw JSON text supplied by the caller.

Within one `db.transaction()`:

1. Look up the idempotency key.
2. If the key exists with the same canonical body, return the already-created flight with HTTP 201. Do not run the aircraft conflict check first; a retry must not conflict with its own earlier booking.
3. If the key exists with a different body, return HTTP 422 `key_reused`.
4. Otherwise, read the scheduled flights for that aircraft.
5. Check the candidate's occupancy interval.
6. If busy, return HTTP 409 `aircraft_busy` and the blocking flight. Do not insert the key.
7. If available, insert the flight and idempotency record atomically.
8. Send HTTP 201 only after the transaction resolves successfully.

Keep a refused booking's key available for a later attempt. The test must prove this by removing the original conflict (for example, cancelling the blocking flight) and retrying the same key and same body. Merely repeating the same still-conflicting request does **not** prove the key was not consumed.

Clarify the key policy: whitespace-only keys are invalid. Avoid silently changing a meaningful nonblank key unless the assessment explicitly defines trimming as part of the key semantics. If retaining `.trim()`, document that normalization and test it consistently.

### 3.3 PATCH `/api/flights/:id`

Validate the body shape before looking up the flight:

- `version` must be a positive safe integer.
- Exactly one allowed change is present: `departsAt` or `status: "cancelled"`.
- Reject extra fields and malformed values as `400 invalid_request`.

Then perform all state-dependent work in one transaction and preserve the assessment's error precedence:

1. Unknown ID: `404 not_found`.
2. Version differs: `409 stale_version`, including the current flight in `error.flight`.
3. Version matches but flight is cancelled: `409 flight_cancelled`.
4. A reschedule conflicts: `409 aircraft_busy`, including the blocking flight.
5. Otherwise apply the change and increment version exactly once.

For rescheduling, calculate arrival from the unchanged route using `flightMinutes()`. Recheck the aircraft's current scheduled flights inside the transaction. Exclude the flight being rescheduled from its own conflict set. Cancellation should retain the row, change status, increment version once, and immediately free its time from future scheduling checks.

Do not add PATCH idempotency unless a test proves the assessment requires it. A retry after a lost PATCH response can legitimately receive `stale_version`; the important guarantee is that the state change is not applied twice and the current version is returned.

## 4. Scheduling algorithm review (P0)

Keep one small reusable helper.

For each scheduled flight:

- `start = Date.parse(departsAt)`
- `end = Date.parse(arrivesAt) + TURNAROUND_MINUTES * 60_000`

Two intervals overlap iff:

`candidateStart < existingEnd && existingStart < candidateEnd`

Requirements:

- Exactly 45 minutes between flights is accepted.
- 44 minutes is rejected.
- Actual overlap is rejected.
- Check conflicts both before and after the candidate in time.
- Ignore cancelled flights.
- Exclude the flight currently being rescheduled.
- Only compare flights belonging to the same aircraft.
- Return a deterministic blocking flight (earliest departure, then ID).

Do not add a database trigger or duplicate scheduling logic in SQL. The transaction is what makes the check-and-insert/update safe against concurrent requests.

## 5. Board correctness review (P0)

Review `client/FlightBoard.tsx` against the screen-reader role/name contract.

### Initial state and list

- Fetch the authoritative flight list on mount.
- Display all flights, including cancelled ones.
- Sort earliest departure first.
- Render a table with accessible name `Flights`.
- Each row shows aircraft registration, origin code, destination code, UTC departure formatted as `YYYY-MM-DD HH:mm`, and `Scheduled` or `Cancelled`.
- Render `Reschedule` and `Cancel flight` only for scheduled flights.
- Use plain native controls and correctly associated labels.

### Airport filter

- Selecting an airport shows only flights whose origin or destination is that airport.
- Deselecting it restores all flights.
- Ensure the table and map use a consistent filtered list, matching the intended behavior of the provided map component.

### Booking form

- Accessible form name: `Book a flight`.
- Accessible control names: `Aircraft`, `From`, `To`, and `Departure (UTC)`.
- Aircraft options display registrations; values remain aircraft IDs.
- Airport options display airport codes.
- The date input is `datetime-local`, but its value is interpreted as UTC, not the browser's local timezone.
- A failed booking keeps the entered values and displays a useful `role="alert"` message.
- A successful booking updates the row immediately without reload.

### Booking idempotency lifecycle

- One logical booking attempt has one stable key.
- Double-clicks and retries after a lost response reuse the same key and same body.
- Disable the button while a request is pending as a UX aid, but do not rely on disabling as the correctness mechanism.
- If the user changes any booking field after a failed attempt, generate a new key for the changed request.
- On success, clear the date field and retire the key so the next booking is a new logical attempt.
- On an ambiguous network failure, do not silently generate a new key for an unchanged request.

### Reschedule and cancel

- Capture the displayed version when `Reschedule` is clicked.
- Submit that version, not a newer value silently read at save time.
- On success, merge the returned flight and close the editor.
- On `stale_version`, replace the row with `error.flight`, show the message, and close/reset the stale editor so the user cannot accidentally resubmit the old version.
- On `aircraft_busy`, show the reason and blocking flight without corrupting the edited flight.
- Cancel immediately, with no confirmation prompt.
- On successful cancel, update the row to `Cancelled` immediately.
- On stale cancellation, show the conflict and reconcile the row from the server's current flight when provided or by refreshing the list.

### Error region

- The `role="alert"` region is empty or absent when there is no current problem.
- Successful user mutations clear the previous mutation error.
- Background polling must not clear an unrelated validation or mutation error. It may clear a server-unreachable message when a successful refresh proves the server is reachable.
- A transient background refresh failure must not permanently hide a later successful state.

## 6. Live updates (Part C, optional; P1)

The current SSE + one-second polling approach is a reasonable small implementation. Do not expand it into a broker or distributed event system.

Verify:

- Mutations notify subscribers only after the database transaction commits.
- SSE sends a refresh hint; the client fetches `GET /api/flights` as authoritative state.
- EventSource reconnects after a server restart.
- The client refreshes on connection/reconnection and continues polling as a fallback.
- Closed subscribers are removed and heartbeat timers are cleaned up.
- A failed SSE connection does not break normal booking, rescheduling, cancellation, or initial loading.
- A colleague's booking, reschedule, and cancellation appear on another open board within 2 seconds.
- After server restart, an open board catches up within 5 seconds without manual reload.

If the SSE path is unstable or consumes time needed for A/B, remove or defer it and keep a tested polling solution. The assessment explicitly values correct A/B over a rushed Part C.

## 7. Required tests to add or strengthen (P0)

The current test files contain useful coverage, but some assertions are too weak to prove the stated behavior. Add focused tests; do not inflate the suite with redundant cases.

### API tests

1. **Concurrency assertion:** for 20 simultaneous overlapping bookings on one aircraft, assert the exact expected number succeeds (one in this fixture), the rest return `aircraft_busy`, and GET shows exactly one scheduled flight. An assertion of “at least one” success is too weak.
2. **Mixed concurrency:** exercise a realistic mix of POST and PATCH requests, including different aircraft, successful updates, conflicts, and stale versions. After all requests settle, independently verify that no same-aircraft scheduled occupancy intervals overlap.
3. **Idempotency same key/same body:** all concurrent responses are 201 and identify the same flight ID; only one row exists.
4. **Idempotency same key/different body:** return 422 `key_reused`; do not create a second flight.
5. **Refused key reuse:** make a booking fail because an aircraft is busy; cancel or otherwise remove the blocking flight; retry the exact same key and body; it must now succeed. This proves the refused attempt did not consume the key.
6. **Crash during 80 bookings:** use the provided test support to kill the actual server while 80 booking requests are in flight. After restart, verify every response that was confirmed as successful corresponds to a persisted flight, no logical booking is duplicated, and retrying each ambiguous booking with its original key cannot create a second flight. Do not substitute 80 identical concurrent requests followed by a clean shutdown; that tests deduplication, not a crash during load.
7. **Crash/restart idempotency:** after a successful booking, restart the process and repeat the same key/body; receive 201 for the same flight ID.
8. **Scheduling boundaries:** exact 45-minute gap succeeds; 44-minute gap fails; overlapping flights fail; cancelled flights are ignored; candidate-before-existing and candidate-after-existing cases are both covered; rescheduling excludes itself.
9. **PATCH precedence:** malformed body -> 400; unknown ID with valid body -> 404; stale version -> 409 with current flight; stale version on a cancelled flight -> `stale_version`; matching version on a cancelled flight -> `flight_cancelled`; conflicting reschedule -> `aircraft_busy` with the blocker.
10. **No mutation on refusal:** after each refused PATCH, assert the stored flight and version are unchanged.
11. **Validation:** missing key, malformed/noncanonical UTC date, unknown aircraft, unknown origin/destination, same origin/destination, invalid version, and extra PATCH fields return `invalid_request`.
12. **UTC:** test exact ISO format acceptance and invalid calendar values/rejected offsets.

### Board tests

1. Initial load and accessible roles/names.
2. Earliest departure ordering, including equal-departure stable behavior if the UI promises it.
3. Airport select and deselect behavior.
4. UTC display and UTC submission in a non-UTC browser timezone.
5. Booking success and immediate local row update.
6. Refused booking displays an alert and retains all values; correcting the form then succeeds.
7. Double-click and lost booking answer result in one flight, no false `aircraft_busy`.
8. Changing booking details after a refusal creates a new key; retrying unchanged details after an ambiguous network error reuses the old key.
9. Successful reschedule and successful cancellation update the row immediately.
10. Stale reschedule shows the colleague's latest flight and an alert; it does not overwrite the colleague's update.
11. Stale cancellation reconciles the row to current server state.
12. Successful action clears the previous mutation alert; background polling does not clear unrelated alerts.

### Part C tests (only after A/B)

- Another client books, reschedules, and cancels; the open board updates without reload.
- Kill/restart the server; the open board catches up without reload within the required window.
- Test the polling fallback with EventSource unavailable.

## 8. Test and review execution order

Use this order. Do not spend time polishing styles.

1. Remove SQLite runtime files from the PR and update `.gitignore`.
2. Read the existing API, scheduling helper, UI, and tests. Make only defects demonstrated by the contract or tests.
3. Strengthen the weak existing concurrency and refused-key tests.
4. Add the real crash-during-load test using the supplied process test support.
5. Add missing API precedence, validation, and scheduling-direction tests.
6. Add missing board retention, UTC, stale cancellation, and alert behavior tests.
7. Run:
   - `npm run typecheck`
   - targeted API tests
   - targeted board tests
   - `npm test`
8. Run the app manually and verify the board in a browser.
9. Verify a fresh database startup and a restart with existing data.
10. Verify the PR changed-file list and inspect the final diff.
11. Only then run or retain Part C tests.

For each command, record the exact command and actual result. Do not write “passes” in `plan.md` unless the command was run against the current branch after the latest code change.

## 9. Final acceptance checklist

Before calling the implementation complete, record evidence for every item:

- [ ] Only intended source/test/docs/ignore files are in the PR; no SQLite runtime database or sidecar files.
- [ ] No provided files (`shared/`, `server/database.ts`, `server/index.ts`, `client/AirportMap.tsx`, `client/main.tsx`, `instruction.md`) were modified.
- [ ] GET returns all flights including cancelled, with deterministic earliest-first ordering.
- [ ] POST validation and error responses match the assessment.
- [ ] Same idempotency key + same body returns 201 with the same flight ID.
- [ ] Same key + different body returns 422.
- [ ] A refused booking does not consume its key, proven by later success after the conflict is removed.
- [ ] All booking state and idempotency persistence are atomic and survive process restart.
- [ ] 20 simultaneous mixed requests preserve the aircraft occupancy invariant and exact success count.
- [ ] The server is killed during an 80-booking workload; confirmed writes survive and retries do not duplicate.
- [ ] PATCH error precedence matches the assessment and stale changes do not overwrite current state.
- [ ] Exact 45-minute turnaround is accepted; 44 minutes is rejected.
- [ ] Cancelled flights do not occupy the aircraft.
- [ ] Board accessible names, filtering, ordering, UTC, booking retention, retry behavior, reschedule, cancel, and stale reconciliation pass.
- [ ] `npm run typecheck` and the full `npm test` pass on the final commit.
- [ ] Part C meets both timing requirements, or is clearly deferred rather than compromising A/B.
- [ ] The candidate can explain every function, transaction boundary, error precedence rule, and test.

## 10. Agent handoff instructions

Work on `hemant/test-rb` only. Do not merge the PR or modify `main`.

First report a short audit of the current implementation against this plan. Then implement only the required fixes and tests. Preserve the existing sound architecture. Do not rewrite working files for stylistic preference.

When finished, provide:

1. Files changed and why.
2. Any requirement that remains incomplete.
3. Exact test commands run and their actual results.
4. A concise explanation of the transaction boundary, idempotency behavior, scheduling interval, version check, UTC handling, and live-update recovery.
5. A final PR changed-file list confirming runtime SQLite files are absent.

Do not claim the crash requirement is verified unless the test actually kills the process while the 80 requests are in flight. Do not claim refused-key behavior is verified unless the same key later succeeds after the conflict is removed.
