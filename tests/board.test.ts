// @vitest-environment jsdom
// Public tests of the board: a few sanity checks, not the graded tests. Add your own.
import { screen, waitFor } from "@testing-library/react";
import { afterEach, test } from "vitest";
import { openBoard, type TestBoard } from "./support/board.tsx";

let board: TestBoard;
afterEach(() => board?.close());

test("the board lists the flights", async () => {
  board = await openBoard((server) =>
    server.book({
      aircraftId: "a1",
      originId: "LAX",
      destinationId: "SFO",
      departsAt: "2026-12-07T14:30:00.000Z",
    }),
  );
  await waitFor(() =>
    board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Scheduled"),
  );
});

test("a dispatcher books a flight", async () => {
  board = await openBoard();
  await board.fillBooking({
    aircraft: "RB-102",
    from: "SEA",
    to: "DEN",
    departure: "2026-12-08T09:00",
  });
  await board.user.click(screen.getByRole("button", { name: "Book" }));
  await waitFor(() =>
    board.row("RB-102", "SEA", "DEN", "2026-12-08 09:00", "Scheduled"),
  );
});
