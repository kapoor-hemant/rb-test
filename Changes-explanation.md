# Dispatch Board: Change Explanation

## Scope

This document explains the implementation and maintainability refactor on `hemant/test-rb`. It does not change `instruction.md` or any provided source file.

## Architecture

### SQLite schema

**Change:** [server/schema.sql](server/schema.sql) stores flights and permanent idempotency mappings in two tables.

**Why:** SQLite survives process termination, and one transaction can create a flight and its idempotency record atomically. This prevents a confirmed booking from losing its retry identity after a crash.

**Alternatives:**

- In-memory maps are simpler but lose all deduplication state after restart.
- One combined flight/idempotency table would duplicate request data and be harder to keep canonical.
- Redis or a separate lock service would add infrastructure without helping the supplied assessment.

### Flight API

**Change:** [server/flights.ts](server/flights.ts) validates requests, performs serialized mutations, returns the assessment error codes, and exposes SSE refresh hints.

**Why:** The supplied `Database.transaction()` serializes mutations and provides `BEGIN IMMEDIATE`, so the server can safely re-read current state and apply a change in one decision boundary.

**Alternatives:**

- SQL-only locking could work for inserts but would scatter conflict/version rules across SQL and application code.
- Optimistic locking alone would not protect POST simultaneously from a lost idempotency response.
- A separate service or repository layer would add indirection for a small assessment codebase.

### SQL column reuse

**Change:** [server/flights.ts](server/flights.ts) now defines `FLIGHT_SELECT_COLUMNS` and reuses it in flight queries.

**Why:** It prevents the same database-to-flight shape from drifting across GET, POST, and PATCH.

**Alternatives:** Repeating the list was straightforward but duplicated a maintainable source of truth. An ORM or query builder would be unnecessary.

### Scheduling helper

**Change:** [server/scheduling.ts](server/scheduling.ts) represents occupancy with half-open intervals.

**Why:** `[departure, arrival + 45 minutes)` makes exactly 45 minutes allowed and 44 minutes conflicting. It also handles conflicts before and after a flight through one overlap condition.

**Alternatives:**

- Checking only flight-duration overlap would incorrectly ignore turnaround.
- Maintaining separate before/after conditions would duplicate the same boundary logic.
- Database triggers would be opaque and make unit testing harder.

### Frontend container

**Change:** [client/FlightBoard.tsx](client/FlightBoard.tsx) owns page state, network handlers, loading, SSE/polling synchronization, and composition.

**Why:** It is the correct orchestration boundary: presentation components do not decide aircraft availability or call mutations directly.

**Alternatives:** A state-management library would add dependencies and lifecycle complexity for a small board.

### Frontend HTTP wrapper

**Change:** [client/flightsApi.ts](client/flightsApi.ts) contains `fetch`, JSON/non-JSON handling, malformed JSON handling, and network-failure translation.

**Why:** Network parsing is a repeatable HTTP concern, but a generic API framework is not needed.

**Alternatives:** Inline fetch calls were functional but duplicated response parsing and made the page component harder to review.

### Frontend pure utilities

**Change:** [client/flightBoardUtils.ts](client/flightBoardUtils.ts) contains response guards, UTC conversion, departure formatting, and version-aware merging.

**Why:** These functions are deterministic and independently testable. Runtime guards prevent malformed JSON from entering flight state.

**Alternatives:** Keeping guards in the component was faster but coupled validation to React and made unit tests circular. A general-purpose collection/validation framework would be excessive.

### Version-aware merge

**Change:** `mergeFlight()` adds missing flights, ignores older incoming versions, accepts equal/newer versions, and sorts by departure plus ID.

**Why:** Polling, SSE, stale responses, and mutation responses can arrive out of order. The server version is a small causal marker that prevents stale UI state.

**Alternatives:** A last-response-wins merge was simpler but could regress the displayed status/departure. Sequence numbers from transport would not match the server version and would add no additional correctness guarantee.

### Flight table

**Change:** [client/FlightTable.tsx](client/FlightTable.tsx) owns table/row presentation and action controls.

**Why:** Page state stays in `FlightBoard.tsx`, while the table receives typed data and callbacks.

**Alternatives:** A generic table framework would add abstractions not justified by one fixed assessment table.

### Editing state

**Change:** Reschedule editing is one `EditingFlight | null` object containing ID, captured version, and new departure.

**Why:** The three fields represented one operation and could become inconsistent if cleared separately.

**Alternatives:** A reducer or state-management library is unnecessary for one row editor.

### Pending mutations

**Change:** Separate reschedule and cancellation sets provide per-flight pending state. The table derives one mutual-exclusion condition for both controls.

**Why:** Prevent duplicate submissions without blocking unrelated flights.

**Alternatives:** A global lock was simpler but degraded other rows. A single pending action map could be more compact, but separate sets make the two operations easier to preserve in the existing code.

### UTC handling

**Change:** `datetimeLocalAsUtc()` interprets `datetime-local` components with `Date.UTC()` and validates calendar components.

**Why:** Browser-local parsing would silently convert a UTC-labelled value according to the machine timezone.

**Alternatives:** `new Date(value).toISOString()` is shorter but timezone-dependent. Sending the raw input would violate the API ISO contract.

### Live updates

**Change:** SSE notifications trigger authoritative GET refreshes, while 1-second polling remains the fallback and GET remains the source of truth.

**Why:** SSE improves update latency, but it is not a durable event log or missed-event replay system.

**Alternatives:** WebSockets would support bidirectional communication but add protocol/state complexity. SSE is small and the existing proxy forwards it.

### Styling

**Change:** [client/styles.css](client/styles.css) uses restrained CSS custom properties, responsive layout, status labels, action wrapping, and visible focus.

**Why:** It improves scanability and keyboard use without adding a UI framework or behavior.

**Alternatives:** A component library would introduce dependencies and classes unrelated to the assessment. Inline styles would make state and layout harder to maintain.

## Tests

### API tests

**Change:** [tests/api.test.ts](tests/api.test.ts) covers concurrency, idempotency, restart/crash behavior, validation, scheduling boundaries, and optimistic concurrency.

**Why:** These tests exercise the real process and SQLite database rather than mocked route internals.

### Board tests

**Change:** [tests/board.test.ts](tests/board.test.ts) exercises actual React interactions, lost answers, stale updates, filtering, Part C refresh behavior, and per-flight pending controls.

**Why:** Hidden tests use roles and labels, so screen-reader-oriented testing protects the same contract.

### Pure utility tests

**Change:** [tests/flightBoardUtils.test.ts](tests/flightBoardUtils.test.ts) directly tests UTC, merge, and response guards.

**Why:** Pure tests are fast and pinpoint utility defects without starting a server.

### Fixture reuse

**Change:** [tests/fixtures.ts](tests/fixtures.ts) provides a canonical valid flight and request factory.

**Why:** It reduces only genuine repeated API setup.

## Interview Defenses

- Transactions serialize mutations and prevent lost concurrent updates.
- Idempotency keys are persistent and atomic with booking creation.
- The occupancy interval is the exact 45-minute rule.
- Versions are checked inside PATCH transactions.
- UTC conversion is explicit.
- The board never decides aircraft availability.
- The server is authoritative for real-time state.
- Polling makes missed SSE events recoverable.
- The refactor removed implementation details from `FlightBoard.tsx` without changing contracts.
