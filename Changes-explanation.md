# Dispatch Board: Change Explanation

This document explains the meaningful changes in the `hemant/test-rb` branch relative to `main`. It is for implementation review and interview preparation, not an additional list of requirements.

## Repository and runtime artifacts

### `.gitignore`

**What changed:** `.gitignore` now excludes `data/`, `*.db-wal`, and `*.db-shm`.

**Why:** SQLite is runtime state. WAL and SHM files can be recreated by the server, and a local database should not become part of an assessment PR.

**Problem addressed:** It prevents the generated database and sidecars from appearing as source-controlled changes.

**Alternatives:**

- Ignoring only `*.db-wal` and `*.db-shm` would leave the main local database possible to commit.
- Keeping the database in Git would give tests local state and make PR diffs noisy.
- Using a database outside `data/` would hide files but not remove the repository cleanliness requirement.

**Selected approach:** Ignore the whole `data/` directory and explicitly ignore SQLite sidecars. The local database remains available for development but is not submitted.

### `data/dispatch.db`

**What changed:** The generated local SQLite database was removed from the branch diff.

**Why:** It is runtime state, not application source.

**Problem addressed:** It prevents committed flights or test state from leaking into an assessment copy.

**Alternatives:**

- Replacing it with a seeded database would not meet a fresh-database test setup.
- Keeping it would create nondeterministic test state.

**Selected approach:** Delete it from version control and let schema startup create fresh runtime state.

### `plan.md`

**What changed:** The temporary internal implementation plan was removed from the branch.

**Why:** It was planning material rather than application source or a long-term assessment deliverable.

**Problem addressed:** Removes internal planning text from the PR changed-file list.

**Alternative:** Keeping it could preserve planning context, but it would add a second implementation instruction document and duplicate `IMPLEMENTATION-GUIDE.md`.

---

## Backend

### `server/schema.sql`

**What changed:** Added restart-safe tables for flights and idempotency keys, with a useful aircraft/departure index.

**Why:** The assessment requires crash recovery, repeated booking safety, and persistent optimistic versions.

**Problem addressed:** The database stores both application state and durable key-to-flight mapping.

**Alternatives:**

- Memory-only state would fail restart tests.
- A combined table could store idempotency fields but would make two concerns less clear.
- Triggers or event sourcing would add no required correctness benefit for this small assessment.

**Selected approach:** Two small tables and an index preserve the core guarantees without infrastructure complexity.

### `server/scheduling.ts`

**What changed:** Added a small scheduling-domain helper using half-open aircraft occupancy intervals.

**Why:** One flight occupies `[departure, arrival + 45 minutes)`.

**Problem addressed:** It validates conflicts before and after existing flights and makes exactly 45 minutes allowed.

**Alternatives:**

- Separate before/after checks duplicate overlap logic.
- Checking only route duration ignores turnaround.
- SQL-only overlap queries would be less direct to unit-test and review.

**Selected approach:** Standard interval overlap is concise:

`candidateStart < existingEnd && existingStart < candidateEnd`

It is reused for POST and PATCH and excludes cancelled flights plus the flight being rescheduled.

### `server/flights.ts`

**What changed:** Added the complete Express API, validation, transaction boundaries, idempotency handling, optimistic concurrency, GET ordering, and SSE notifications.

**Why:** The supplied database abstraction already provides transaction serialization, so the implementation does not need a lock service or a second database connection.

**Problem addressed:** It enforces the required API behavior under concurrent requests and crashes.

**Key decisions:**

- Idempotency lookup happens before scheduling availability. Otherwise a retry of an existing successful booking could appear to conflict with the flight created by that same request.
- Flight insert and idempotency insert are in the same transaction.
- A refused booking does not insert or consume its key.
- PATCH compares version inside the serialized transaction.
- The error order follows `instruction.md`: invalid, not found, stale, cancelled, busy.
- Cancelled flights remain stored but are excluded from scheduling.
- A repeated column list is represented by `FLIGHT_SELECT_COLUMNS` for consistent row mapping.
- SSE is notified only after mutation transaction success.

**Alternatives:**

- Memory-only deduplication would lose retry state on restart.
- Checking schedule first for a repeated key could incorrectly return an aircraft-busy response.
- Patching without a transaction could overwrite concurrent changes.
- Repositories or services would create extra abstraction for a small codebase.

**Trade-off:** [server/flights.ts](server/flights.ts) is larger than a minimal CRUD route file because it owns validation and the assessment's state-dependent error precedence. That is appropriate; it stays a route module rather than gaining a repository or service layer.

---

## Frontend

### `client/FlightBoard.tsx`

**What changed:** The original placeholder became the page-level container for loading, polling/SSE, booking, rescheduling, cancellation, filtering, alerts, editing, and per-flight pending states.

**Why:** React state and mutation orchestration belong together at the page/container boundary.

**Problem addressed:** It coordinates server-authoritative data with the form and table without moving API or database logic into the map or row component.

**Meaningful implementation details:**

- One booking key remains stable for an unchanged logical retry.
- The key changes when the booking body changes.
- A lost booking answer remains retryable.
- Reschedule captures the original displayed version.
- Cancellation and rescheduling use separate per-flight pending sets, and the table derives one mutual-exclusion state.
- `refreshSequenceRef` prevents older GET completions from being applied after newer refreshes.
- `mutationRevisionRef` prevents stale GET results from overwriting newer mutation responses.
- The effect performs one initial GET.
- SSE is the notification mechanism; GET is authoritative.
- While SSE is healthy, periodic polling is stopped.
- On SSE error, it refreshes once and starts a one-second fallback.
- On SSE open, it refreshes once and stops fallback polling.
- Missing or failed EventSource construction starts polling.
- Unmount closes SSE and clears polling.

**Alternatives:**

- Global mutation locks would simplify UI code but block unrelated rows.
- A state-management library would be disproportionate for this one board.
- Using SSE payloads as flight state would be unsafe because notifications are hints rather than durable event history.
- Polling continuously even with healthy SSE would add avoidable traffic.

**Selected approach:** Keep the existing minimal React state and preserve sequence/revision guards; combine only clearly one-operation editing state.

### `client/FlightTable.tsx`

**What changed:** Added a small presentation component for the table and row controls.

**Why:** The table was the largest amount of presentation markup in `FlightBoard.tsx`.

**Problem addressed:** It separates row rendering and accessible controls from page orchestration.

**Trade-off:** It receives explicit data, editing state, pending sets, and callbacks. This is slightly more props than a monolithic component, but the dependencies are visible and no generic table framework is introduced.

### `client/flightBoardUtils.ts`

**What changed:** Extracted pure guards, UTC conversion, departure formatting, and version-aware merging.

**Why:** These functions are deterministic and can be unit-tested without React or network setup.

**Problem addressed:** It prevents malformed API data from entering state and prevents older async responses from replacing newer flight versions.

**Runtime validation:**

- Flight IDs and route fields are required.
- Dates are canonical UTC ISO values.
- Status is scheduled or cancelled.
- Version is a positive safe integer.
- Error bodies use a supported code and valid message.
- A nested `error.flight` is validated before it is accepted.

**Alternatives:** Inline guards were less reusable and tied to the component. A validation library would be unnecessary for this small response shape.

### `client/flightsApi.ts`

**What changed:** Added a small HTTP wrapper for `fetch`, JSON parsing, text/non-JSON handling, and network-failure translation.

**Why:** Response parsing and network failure handling should not live in every React handler.

**Problem addressed:** Malformed or primitive JSON does not bypass UI guards or appear as a successful flight.

**Alternatives:** Repeated fetch blocks were smaller initially but duplicated parsing and made malformed-response behavior inconsistent.

### `client/styles.css`

**What changed:** Replaced the basic template CSS with custom-property-based dashboard styling, responsive layout, visible focus, status labels, action wrapping, and table overflow.

**Why:** The board must remain usable on desktop and narrow screens while preserving the restrained functional appearance.

**Problem addressed:** It improves scanability and keyboard interaction without changing content or accessible names.

**Alternatives:** A CSS framework would add dependencies and classes. Inline styles would be less maintainable. The selected change remains plain CSS with only local custom properties.

---

## Tests

### `tests/api.test.ts`

**What changed:** Expanded public smoke coverage into focused API regression coverage.

**Problems protected:**

- Exact turnaround boundaries.
- Concurrent booking and exact success counts.
- Persistent idempotency and key reuse.
- Crashes and restart behavior.
- Validation and malformed payload precedence.
- Stale/cancelled/busy PATCH behavior.
- Cancelled flights not occupying aircraft.
- Mixed scheduling updates leave no overlaps.
- Refused keys remain reusable.
- Refused PATCHes leave state and versions unchanged.

**Trade-off:** The crash test uses real process SIGKILL and restart rather than mocking SQLite or route functions. It is slower, but it proves the supplied process behavior.

### `tests/board.test.ts`

**What changed:** Added accessible, interaction, stale-response, retry, timezone, filtering, sorting, pending-action, and live-update integration coverage.

**Problems protected:**

- Required role and label names.
- Booking and lost-answer retry.
- Refused booking form retention.
- UTC display and submission.
- Stale reschedule/cancel reconciliation.
- Airport filtering.
- Sorting and immediate local updates.
- Per-flight reschedule/cancel pending states.
- Colleague updates and restart catch-up where covered.

**Trade-off:** Board tests use the real server and proxy plus jsdom rather than a mocked fetch implementation. This is slower than isolated component tests but better exercises the actual API/UI boundary.

### `tests/fixtures.ts`

**What changed:** Added a canonical valid `FlightRequest` and small override factory.

**Why:** It reduces repeated setup for genuine API and board fixture data.

**Alternatives:** A broad test factory framework would duplicate setup patterns and hide the request values. The single fixture is small and explicit.

### `tests/flightBoardUtils.test.ts`

**What changed:** Added focused unit tests for UTC conversion, invalid dates, response guards, and version-aware merging.

**Why:** Pure utility behavior can be tested without starting the React board or Express process.

**Trade-off:** It complements, rather than replaces, the API and board integration tests.

### `tests/liveUpdates.test.tsx`

**What changed:** Added fake-EventSource lifecycle tests and a deterministic delayed-GET stale-response test.

**Coverage:**

- Initial GET.
- SSE open refresh and no polling.
- SSE message refresh.
- Repeated SSE errors starting one fallback interval.
- SSE open stopping fallback polling.
- Missing EventSource starting polling.
- Unmount closing SSE and clearing polling.
- A delayed older GET not overwriting a newer mutation.

**Why:** Timers and EventSource lifecycle behavior are easier to prove with a fake EventSource than with real wall-clock timing.

**Alternatives:** A real browser/E2E test would add more setup and still need timing control. The fake lifecycle test proves resource and trigger behavior while existing board integration tests exercise real server polling.

**Limitation:** Fake EventSource tests do not prove real network delivery timing. They complement the real board colleague/restart tests rather than replacing them.

---

## Documentation

### `IMPLEMENTATION-GUIDE.md`

**What changed:** Expanded into a sequential repository orientation, backend, frontend, live-update, verification, and acceptance-guide for a new developer or agent.

**Why:** The implementation is easier to reconstruct and defend when each phase names the files, gates, commands, and outcomes.

### `Changes-explanation.md`

**What changed:** Expanded to explain meaningful diff categories, alternatives, trade-offs, and interview defenses.

**Why:** It separates implementation choices from line-by-line code review and explains why the approach fits a three-hour assessment.

## Interview summary

- SQLite plus serialized transactions is the correctness boundary for concurrency and crash recovery.
- Idempotency is persisted and atomic with booking creation.
- The occupancy interval is the exact scheduling rule.
- Optimistic versions are checked inside the transaction.
- UTC conversion is explicit and independent of browser timezone.
- React state is local to visible dispatch operations, with the server authoritative.
- SSE is a notification hint; GET and polling provide authoritative or fallback state.
- Frontend modules separate presentation, page orchestration, HTTP handling, and pure utilities.
