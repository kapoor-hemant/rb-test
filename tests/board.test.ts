// @vitest-environment jsdom
// Public tests of the board: a few sanity checks, not the graded tests. Add your own.
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { openBoard, type TestBoard } from "./support/board.tsx";
import type { Flight } from "../shared/types.ts";
import { mergeFlight } from "../client/FlightBoard.tsx";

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

test("a lost booking answer is safe when the user retries", async () => {
  board = await openBoard();
  await board.fillBooking({
    aircraft: "RB-102",
    from: "SEA",
    to: "DEN",
    departure: "2026-12-08T09:00",
  });
  board.loseNextAnswer("POST");
  await board.user.click(screen.getByRole("button", { name: "Book" }));
  await waitFor(() => {
    expect((screen.getByRole("button", { name: "Book" }) as HTMLButtonElement).disabled).toBe(false);
  });
  await board.user.click(screen.getByRole("button", { name: "Book" }));
  await waitFor(() =>
    board.row("RB-102", "SEA", "DEN", "2026-12-08 09:00", "Scheduled"),
  );
  expect(board.rows().filter((row) => row.includes("RB-102") && row.includes("SEA"))).toHaveLength(1);
  expect(screen.queryByRole("alert")).toBeNull();
  const form = within(screen.getByRole("form", { name: "Book a flight" }));
  await waitFor(() =>
    expect((form.getByLabelText("Departure (UTC)") as HTMLInputElement).value).toBe(""),
  );
});

test("saving a stale reschedule shows the colleague's flight", async () => {
  let original: Flight | undefined;
  board = await openBoard(async (server) => {
    const answer = await server.book({
      aircraftId: "a1",
      originId: "LAX",
      destinationId: "SFO",
      departsAt: "2026-12-07T14:30:00.000Z",
    });
    original = answer.body as Flight;
  });

  let row: HTMLElement;
  await waitFor(() => {
    row = board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Scheduled");
  });
  row = board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Scheduled");
  await board.user.click(within(row).getByRole("button", { name: "Reschedule" }));
  const input = within(row).getByLabelText("New departure (UTC)");
  await board.user.clear(input);
  await board.user.type(input, "2026-12-07T16:00");

  await board.server.change(original!.id, {
    version: 1,
    departsAt: "2026-12-07T15:30:00.000Z",
  });
  await board.user.click(within(row).getByRole("button", { name: "Save" }));

  await waitFor(() => {
    expect(screen.getByRole("alert").textContent).toContain("changed");
  });
  await waitFor(() =>
    board.row("RB-101", "LAX", "SFO", "2026-12-07 15:30", "Scheduled"),
  );
});

test("the airport map filter can show and restore all flights", async () => {
  board = await openBoard(async (server) => {
    await server.book({
      aircraftId: "a1",
      originId: "LAX",
      destinationId: "SFO",
      departsAt: "2026-12-07T14:30:00.000Z",
    });
    await server.book({
      aircraftId: "a2",
      originId: "SEA",
      destinationId: "DEN",
      departsAt: "2026-12-08T09:00:00.000Z",
    });
  });

  await waitFor(() => expect(board.rows()).toHaveLength(2));
  await board.user.click(screen.getByRole("button", { name: "Map LAX" }));
  await waitFor(() => expect(board.rows()).toHaveLength(1));
  expect(board.rows()[0]).toContain("LAX");
  await board.user.click(screen.getByRole("button", { name: "Map LAX" }));
  await waitFor(() => expect(board.rows()).toHaveLength(2));
});

test("cancel and successful reschedule update the visible flight immediately", async () => {
  board = await openBoard(async (server) => {
    await server.book({
      aircraftId: "a1",
      originId: "LAX",
      destinationId: "SFO",
      departsAt: "2026-12-07T14:30:00.000Z",
    });
  });

  let row: HTMLElement;
  await waitFor(() => {
    row = board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Scheduled");
  });
  row = board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Scheduled");
  await board.user.click(within(row).getByRole("button", { name: "Reschedule" }));
  const input = within(row).getByLabelText("New departure (UTC)");
  await board.user.clear(input);
  await board.user.type(input, "2026-12-07T15:30");
  await board.user.click(within(row).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    board.row("RB-101", "LAX", "SFO", "2026-12-07 15:30", "Scheduled"),
  );

  row = board.row("RB-101", "LAX", "SFO", "2026-12-07 15:30", "Scheduled");
  await board.user.click(within(row).getByRole("button", { name: "Cancel flight" }));
  await waitFor(() =>
    board.row("RB-101", "LAX", "SFO", "2026-12-07 15:30", "Cancelled"),
  );
});

test("a refused booking retains values and can be corrected", async () => {
  board = await openBoard(async (server) => {
    await server.book({
      aircraftId: "a1",
      originId: "LAX",
      destinationId: "SFO",
      departsAt: "2026-12-07T14:30:00.000Z",
    });
  });

  await board.fillBooking({
    aircraft: "RB-101",
    from: "SEA",
    to: "DEN",
    departure: "2026-12-07T14:45",
  });
  await board.user.click(screen.getByRole("button", { name: "Book" }));
  await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());

  const form = within(screen.getByRole("form", { name: "Book a flight" }));
  expect((form.getByLabelText("Aircraft") as HTMLSelectElement).value).toBe("a1");
  expect((form.getByLabelText("From") as HTMLSelectElement).value).toBe("SEA");
  expect((form.getByLabelText("To") as HTMLSelectElement).value).toBe("DEN");
  expect((form.getByLabelText("Departure (UTC)") as HTMLInputElement).value).toBe("2026-12-07T14:45");

  await board.user.selectOptions(form.getByLabelText("Aircraft"), "a2");
  await board.user.click(screen.getByRole("button", { name: "Book" }));
  await waitFor(() =>
    board.row("RB-102", "SEA", "DEN", "2026-12-07 14:45", "Scheduled"),
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the list is sorted by departure and stale cancellation reconciles", async () => {
  let original: Flight | undefined;
  board = await openBoard(async (server) => {
    const late = await server.book({
      aircraftId: "a2",
      originId: "SEA",
      destinationId: "DEN",
      departsAt: "2026-12-08T09:00:00.000Z",
    });
    expect(late.status).toBe(201);
    const early = await server.book({
      aircraftId: "a1",
      originId: "LAX",
      destinationId: "SFO",
      departsAt: "2026-12-07T14:30:00.000Z",
    });
    original = early.body as Flight;
  });

  await waitFor(() => expect(board.rows()).toHaveLength(2));
  expect(board.rows()[0]).toContain("2026-12-07 14:30");
  expect(board.rows()[1]).toContain("2026-12-08 09:00");

  await board.server.change(original!.id, {
    version: 1,
    status: "cancelled",
  });

  const scheduledRow = board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Scheduled");
  await board.user.click(within(scheduledRow).getByRole("button", { name: "Cancel flight" }));
  await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  await waitFor(() =>
    board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Cancelled"),
  );
});

test("datetime-local UTC submission is timezone independent", async () => {
  board = await openBoard();
  await board.fillBooking({
    aircraft: "RB-103",
    from: "LAX",
    to: "SFO",
    departure: "2026-12-07T14:30",
  });
  await board.user.click(screen.getByRole("button", { name: "Book" }));
  await waitFor(() =>
    board.row("RB-103", "LAX", "SFO", "2026-12-07 14:30", "Scheduled"),
  );

  const flights = await board.server.list();
  expect(flights).toHaveLength(1);
  expect(flights[0].departsAt).toBe("2026-12-07T14:30:00.000Z");
});

test("colleague booking appears through live refresh", async () => {
  board = await openBoard();
  await board.server.book({
    aircraftId: "a4",
    originId: "JFK",
    destinationId: "ORD",
    departsAt: "2026-12-09T11:15:00.000Z",
  });
  await waitFor(
    () => board.row("RB-104", "JFK", "ORD", "2026-12-09 11:15", "Scheduled"),
    { timeout: 2000 },
  );
});

test("open board catches up after server restart", async () => {
  board = await openBoard();
  await board.server.kill();
  await board.server.restart();
  await board.server.book({
    aircraftId: "a3",
    originId: "ATL",
    destinationId: "MIA",
    departsAt: "2026-12-10T08:45:00.000Z",
  });
  await waitFor(
    () => board.row("RB-103", "ATL", "MIA", "2026-12-10 08:45", "Scheduled"),
    { timeout: 5000 },
  );
});

test("an older GET cannot overwrite a newer mutation", async () => {
  board = await openBoard(async (server) => {
    await server.book({
      aircraftId: "a1",
      originId: "LAX",
      destinationId: "SFO",
      departsAt: "2026-12-07T14:30:00.000Z",
    });
  });

  let row: HTMLElement;
  await waitFor(() => {
    row = board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Scheduled");
  });
  row = board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Scheduled");
  const originalFetch = globalThis.fetch;
  let releaseStale!: () => void;
  let markStarted!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseStale = resolve;
  });
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let delayNextGet = true;

  globalThis.fetch = (async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const method = init?.method ?? "GET";
    if (delayNextGet && method === "GET" && url.includes("/api/flights")) {
      delayNextGet = false;
      const response = await originalFetch(input, init);
      markStarted();
      await gate;
      return response;
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  try {
    await started;
    row = board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Scheduled");
    await board.user.click(within(row).getByRole("button", { name: "Cancel flight" }));
    await waitFor(() =>
      board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Cancelled"),
    );
    releaseStale();
    await waitFor(() =>
      board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Cancelled"),
    );
  } finally {
    releaseStale();
    globalThis.fetch = originalFetch;
  }
});

test("colleague reschedule appears through live refresh", async () => {
  board = await openBoard(async (server) => {
    await server.book({
      aircraftId: "a1",
      originId: "LAX",
      destinationId: "SFO",
      departsAt: "2026-12-07T14:30:00.000Z",
    });
  });
  const flight = (await board.server.list())[0];
  await board.server.change(flight.id, {
    version: flight.version,
    departsAt: "2026-12-07T16:30:00.000Z",
  });
  await waitFor(
    () => board.row("RB-101", "LAX", "SFO", "2026-12-07 16:30", "Scheduled"),
    { timeout: 2000 },
  );
});

test("colleague cancellation appears through live refresh", async () => {
  board = await openBoard(async (server) => {
    await server.book({
      aircraftId: "a2",
      originId: "SEA",
      destinationId: "DEN",
      departsAt: "2026-12-08T09:00:00.000Z",
    });
  });
  const flight = (await board.server.list())[0];
  await board.server.change(flight.id, {
    version: flight.version,
    status: "cancelled",
  });
  await waitFor(
    () => board.row("RB-102", "SEA", "DEN", "2026-12-08 09:00", "Cancelled"),
    { timeout: 2000 },
  );
});

test("polling refresh works when EventSource is unavailable", async () => {
  const originalEventSource = globalThis.EventSource;
  Object.assign(globalThis, { EventSource: undefined });
  board = await openBoard();
  Object.assign(globalThis, { EventSource: originalEventSource });

  await board.server.book({
    aircraftId: "a4",
    originId: "JFK",
    destinationId: "ORD",
    departsAt: "2026-12-09T11:15:00.000Z",
  });
  await waitFor(
    () => board.row("RB-104", "JFK", "ORD", "2026-12-09 11:15", "Scheduled"),
    { timeout: 5000 },
  );
});

test("mergeFlight ignores delayed older versions and accepts reverse order", async () => {
  const version1: Flight = {
    id: "flight-1",
    aircraftId: "a1",
    originId: "LAX",
    destinationId: "SFO",
    departsAt: "2026-12-07T14:30:00.000Z",
    arrivesAt: "2026-12-07T15:52:00.000Z",
    status: "scheduled",
    version: 1,
  };
  const version2: Flight = {
    ...version1,
    departsAt: "2026-12-07T16:30:00.000Z",
    arrivesAt: "2026-12-07T17:52:00.000Z",
    version: 2,
  };

  let newest = mergeFlight([version1], version2);
  await Promise.resolve();
  newest = mergeFlight(newest, version1);
  expect(newest).toHaveLength(1);
  expect(newest[0]).toMatchObject({
    version: 2,
    status: "scheduled",
    departsAt: "2026-12-07T16:30:00.000Z",
  });

  let reverse = mergeFlight([version1], version1);
  reverse = mergeFlight(reverse, version2);
  expect(reverse[0]).toMatchObject({
    version: 2,
    status: "scheduled",
    departsAt: "2026-12-07T16:30:00.000Z",
  });

  const cancelledV3: Flight = { ...version2, status: "cancelled", version: 3 };
  reverse = mergeFlight(reverse, cancelledV3);
  expect(reverse[0].status).toBe("cancelled");
  expect(reverse[0].version).toBe(3);
});

test("cancel controls disable only for the flight being cancelled", async () => {
  board = await openBoard(async (server) => {
    await server.book({
      aircraftId: "a1",
      originId: "LAX",
      destinationId: "SFO",
      departsAt: "2026-12-07T14:30:00.000Z",
    });
    await server.book({
      aircraftId: "a2",
      originId: "SEA",
      destinationId: "DEN",
      departsAt: "2026-12-08T09:00:00.000Z",
    });
  });

  await waitFor(() => {
    board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Scheduled");
    board.row("RB-102", "SEA", "DEN", "2026-12-08 09:00", "Scheduled");
  });
  const firstRow = board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Scheduled");
  const secondRow = board.row("RB-102", "SEA", "DEN", "2026-12-08 09:00", "Scheduled");
  board.loseNextAnswer("PATCH");
  await board.user.click(within(firstRow).getByRole("button", { name: "Cancel flight" }));

  await waitFor(() => {
    const cancelling = within(firstRow).getByRole("button", { name: "Cancelling..." }) as HTMLButtonElement;
    expect(cancelling.disabled).toBe(true);
  });
  const secondCancel = within(secondRow).getByRole("button", { name: "Cancel flight" }) as HTMLButtonElement;
  expect(secondCancel.disabled).toBe(false);

  await waitFor(() => {
    expect(within(firstRow).getByRole("button", { name: "Cancel flight" })).toBeTruthy();
  });
});

test("reschedule disables both actions for only that flight until it settles", async () => {
  board = await openBoard(async (server) => {
    await server.book({
      aircraftId: "a1",
      originId: "LAX",
      destinationId: "SFO",
      departsAt: "2026-12-07T14:30:00.000Z",
    });
    await server.book({
      aircraftId: "a2",
      originId: "SEA",
      destinationId: "DEN",
      departsAt: "2026-12-08T09:00:00.000Z",
    });
  });

  await waitFor(() => {
    board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Scheduled");
    board.row("RB-102", "SEA", "DEN", "2026-12-08 09:00", "Scheduled");
  });
  const firstRow = board.row("RB-101", "LAX", "SFO", "2026-12-07 14:30", "Scheduled");
  const secondRow = board.row("RB-102", "SEA", "DEN", "2026-12-08 09:00", "Scheduled");

  await board.user.click(within(firstRow).getByRole("button", { name: "Reschedule" }));
  const input = within(firstRow).getByLabelText("New departure (UTC)");
  await board.user.clear(input);
  await board.user.type(input, "2026-12-07T15:30");

  board.loseNextAnswer("PATCH");
  await board.user.click(within(firstRow).getByRole("button", { name: "Save" }));

  await waitFor(() => {
    expect((within(firstRow).getByRole("button", { name: "Reschedule" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(firstRow).getByRole("button", { name: "Cancel flight" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(firstRow).getByRole("button", { name: "Saving..." }) as HTMLButtonElement).disabled).toBe(true);
  });

  expect((within(secondRow).getByRole("button", { name: "Reschedule" }) as HTMLButtonElement).disabled).toBe(false);
  expect((within(secondRow).getByRole("button", { name: "Cancel flight" }) as HTMLButtonElement).disabled).toBe(false);

  await waitFor(() => {
    expect((within(firstRow).getByRole("button", { name: "Reschedule" }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(firstRow).getByRole("button", { name: "Cancel flight" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
