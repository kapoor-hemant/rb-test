# Dispatch Board

## Overview

Ribbit Air is live! The aircraft fly themselves, the cargo is loaded, and the flight schedule is... a shared spreadsheet. Last Tuesday two dispatchers booked RB-102 at the same moment, and it was expected in Denver and Miami that afternoon. RB-102 is very good, but not that good.

You are building the replacement: a dispatch board where several dispatchers, some on bad airfield Wi-Fi, book, reschedule and cancel flights at the same time.

## Problem Structure

This coding assessment has three parts:

##### Part A: The flights API (REQUIRED)

Implement the server: booking and changing flights, correct when requests overlap, repeat, or the server crashes.

##### Part B: The board (REQUIRED)

Implement the React board that dispatchers use.

##### Part C: Live updates (OPTIONAL)

Show every dispatcher their colleagues' changes as they happen.

**Important Note:** Work in order, and only start Part C if you have time remaining. Please cap your effort at 3 hours for the entire assessment. If you run out of time, be ready to tell us what is missing.

We will be assessing the design choices you make, how you justify them, and whether the system stays correct when things go wrong. Looks are not graded.

## Getting Started

The project installs and starts by itself when it opens. If it does not, use the terminal:

1. `npm install`, then `npm run dev` starts the server (port 3001) and the board (port 5173). Both reload when you save; after editing `schema.sql`, restart the server.
2. `npm test` runs the public tests. They are a few sanity checks, not the graded tests; the graded tests are hidden (see Acceptance Specs).
3. `npm run typecheck` checks the types.

The database is a file in `data/`. Delete the folder to start from scratch.

## Flights

Ribbit has 4 aircraft and 12 airports (`shared/fleet.ts`). A `Flight` (`shared/types.ts`) takes one aircraft from an origin to a different destination. It arrives `flightMinutes(origin, destination)` after it departs.

**The rule:** an aircraft flies one flight at a time, and needs at least 45 minutes (`TURNAROUND_MINUTES`) on the ground between two flights. Exactly 45 is enough. Cancelled flights do not count.

All times are UTC, in the format of `Date.toISOString()`: `2026-12-07T14:30:00.000Z`. Any date is allowed, including past ones.

## Part A: The API

| Request                                              | Body                                                            | Success                                                           |
| ---------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------- |
| `GET /api/flights`                                   |                                                                 | `200`, all flights (cancelled ones too), earliest departure first |
| `POST /api/flights` with an `Idempotency-Key` header | `FlightRequest`                                                 | `201`, the new flight                                             |
| `PATCH /api/flights/:id`                             | `FlightChange`: a new `departsAt`, **or** `status: "cancelled"` | `200`, the changed flight                                         |

Every refused request changes nothing, and answers with an `ErrorBody`. If several errors apply, answer with the first one in this table:

| Status | `code`             | When                                                                                                               |
| ------ | ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| 400    | `invalid_request`  | A missing header, a missing or malformed value, an unknown aircraft or airport, or the same origin and destination |
| 404    | `not_found`        | There is no flight with this id                                                                                    |
| 422    | `key_reused`       | The `Idempotency-Key` already booked a flight with a different body                                                |
| 409    | `stale_version`    | `version` is not the flight's current version. `error.flight` is the flight as it is now                           |
| 409    | `flight_cancelled` | The flight is cancelled, and can no longer change                                                                  |
| 409    | `aircraft_busy`    | The change would break the rule above. `error.flight` is a flight that is in the way                               |

### Requirements

1.  **Simultaneous requests:** the rule always holds, however many requests arrive at once.
2.  **Repeated bookings:** clients send a booking again when they get no answer. Requests with the same `Idempotency-Key` and the same body book one flight, and all of them answer `201` with it. A refused booking does not use up its key.
3.  **No lost changes:** a change only applies to the version the dispatcher was looking at.
4.  **Crashes:** the server process can be killed at any moment. After a restart, everything it had confirmed is still there, and requirement 2 still holds.

## Part B: The Board

`FlightBoard` shows the map (provided), the list of flights and a booking form. The hidden tests find things the way a screen reader does, by role and label, so use these names and plain `<select>`, `<input>` and `<button>` elements:

| Element                        | Role and name          | Contents                                                                                                                                          |
| ------------------------------ | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Flight list                    | `table` "Flights"      | One row per flight: registration, the two airport codes, departure as `2026-12-07 14:30`, and `Scheduled` or `Cancelled`                          |
| Booking form                   | `form` "Book a flight" | Selects "Aircraft" (registrations), "From" and "To" (options contain the airport code); a `datetime-local` input "Departure (UTC)"; button "Book" |
| In each scheduled row          |                        | Buttons "Reschedule" and "Cancel flight" (cancels immediately, without asking)                                                                    |
| In the row, after "Reschedule" |                        | A `datetime-local` input "New departure (UTC)" and a button "Save"                                                                                |
| Problems                       | `alert`                | What went wrong, for a dispatcher to read. Empty or absent when nothing is wrong                                                                  |

### Requirements

1.  **List:** earliest departure first. Selecting an airport on the map shows only the flights from or to it; deselecting it shows all flights again.
2.  **Own changes:** what a dispatcher books, reschedules or cancels shows in the list without a reload.
3.  **Refused bookings:** the dispatcher sees why, keeps what they entered, and can correct it and book.
4.  **Impatience and bad Wi-Fi:** a dispatcher double-clicks "Book", or gets no answer and clicks it again. That is one booking, and it ends without an error: nobody should be told that the aircraft is busy with the flight they just booked.
5.  **Colleagues:** if a colleague changes a flight after the dispatcher clicked "Reschedule" on it, saving must not overwrite the colleague's change. The dispatcher sees a problem message and the colleague's version of the flight.

## Part C: Live Updates

1.  Colleagues' changes appear on every open board within 2 s, without a reload.
2.  After the server was down, open boards catch up within 5 s of its return, without a reload.

How you do it is up to you. `createFlightsRouter()` receives the HTTP server in case you need it, and the development proxy forwards WebSockets.

## Files

| File                                          | Status    | Contents                                                                          |
| --------------------------------------------- | --------- | --------------------------------------------------------------------------------- |
| `server/flights.ts`                           | **Yours** | The API                                                                           |
| `server/schema.sql`                           | **Yours** | The database schema; runs at every start                                          |
| `client/FlightBoard.tsx`, `client/styles.css` | **Yours** | The board                                                                         |
| `tests/*.test.ts`, `tests/*.test.tsx`         | **Yours** | The public tests. Add your own                                                    |
| `shared/`                                     | Provided  | Types, aircraft, airports and flight times                                        |
| `server/database.ts`, `server/index.ts`       | Provided  | The database (SQLite) and the server start                                        |
| `client/AirportMap.tsx`, `client/main.tsx`    | Provided  | The map and the page start                                                        |
| `tests/support/`                              | Provided  | Runs your server, and your board against it. Can kill the server and lose answers |

Add any files you like in `server/`, `client/` and `tests/`.

## Acceptance Specs

The hidden tests run your real server and your real board, with a fresh database for every test.

| Spec                      | Limit                                                                                        |
| ------------------------- | -------------------------------------------------------------------------------------------- |
| **Simultaneous requests** | 20 at once, in any mix: the rule always holds, and exactly the right number succeed          |
| **Crashes**               | The server is killed while it handles 80 bookings; nothing confirmed is lost or booked twice |
| **Board**                 | Answers to a click within 4 s                                                                |
| **Live updates (Part C)** | Open boards catch up within 5 s of the server's return, including colleagues' new flights    |

## Rules

- **Language:** TypeScript, with React on the client and Express on the server. You may add npm packages; keep the existing ones and their versions.
- **Database:** use the provided one, through `server/database.ts`.
- **Provided files:** the hidden tests use fresh copies of them, so modifying them won't help you.
- **Tests:** write the ones you would want before letting a colleague change this code.
- **Assistance:** You may use any tools (including AI) to assist you. However, you must be prepared to fully explain, defend, and modify every line of your code during the follow-up interview.

## Evaluation Criteria

You will be graded on:

- **Hidden Tests:** the requirements above, on the API and on the board.
- **Code Quality:** structure, naming, types and tests, on both sides.
- **Interview Performance:** your ability to explain your decisions and trade-offs, and to extend and review code with us.

_Correct and well-reasoned Parts A and B will score higher than a hastily thrown-together Part C._
