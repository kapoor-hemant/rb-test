// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const requestMock = vi.hoisted(() => vi.fn());

vi.mock("../client/flightsApi.ts", () => ({
  request: requestMock,
}));

vi.mock("../client/AirportMap.tsx", () => ({
  AirportMap: () => <div />,
}));

import { FlightBoard } from "../client/FlightBoard.tsx";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onopen: ((event?: Event) => void) | null = null;
  onmessage: ((event?: MessageEvent) => void) | null = null;
  onerror: ((event?: Event) => void) | null = null;
  closed = false;

  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }

  close() {
    this.closed = true;
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  requestMock.mockReset();
  requestMock.mockResolvedValue({ status: 200, body: [] });
  FakeEventSource.instances = [];
  Object.assign(globalThis, { EventSource: FakeEventSource });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.assign(globalThis, { EventSource: undefined });
});

test("SSE connected refreshes on open and does not poll", async () => {
  render(<FlightBoard />);
  await act(async () => {});

  expect(requestMock).toHaveBeenCalledTimes(1);
  const events = FakeEventSource.instances[0];

  await act(async () => {
    events.onopen?.();
  });
  expect(requestMock).toHaveBeenCalledTimes(2);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(2200);
  });
  expect(requestMock).toHaveBeenCalledTimes(2);

  expect(events.closed).toBe(false);
});

test("SSE message triggers an authoritative GET", async () => {
  render(<FlightBoard />);
  await act(async () => {});
  const events = FakeEventSource.instances[0];

  await act(async () => {
    events.onmessage?.();
  });
  expect(requestMock).toHaveBeenCalledTimes(2);
});

test("SSE error starts one fallback polling interval", async () => {
  render(<FlightBoard />);
  await act(async () => {});
  const events = FakeEventSource.instances[0];

  await act(async () => {
    events.onerror?.();
  });
  expect(requestMock).toHaveBeenCalledTimes(2);

  await act(async () => {
    events.onerror?.();
  });
  expect(requestMock).toHaveBeenCalledTimes(2);
  const callsAfterErrors = requestMock.mock.calls.length;

  await act(async () => {
    await vi.advanceTimersByTimeAsync(2100);
  });
  expect(requestMock.mock.calls.length).toBeGreaterThan(callsAfterErrors);
});

test("SSE open refreshes once and stops fallback polling", async () => {
  render(<FlightBoard />);
  await act(async () => {});
  const events = FakeEventSource.instances[0];

  await act(async () => {
    events.onerror?.();
    events.onerror?.();
  });
  const callsAfterError = requestMock.mock.calls.length;

  await act(async () => {
    events.onopen?.();
  });
  const callsAfterOpen = requestMock.mock.calls.length;
  expect(callsAfterOpen).toBeGreaterThan(callsAfterError);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(2200);
  });
  expect(requestMock).toHaveBeenCalledTimes(callsAfterOpen);
});

test("missing EventSource starts polling fallback", async () => {
  Object.assign(globalThis, { EventSource: undefined });
  render(<FlightBoard />);
  await act(async () => {});
  const initialCalls = requestMock.mock.calls.length;

  await act(async () => {
    await vi.advanceTimersByTimeAsync(2100);
  });
  expect(requestMock.mock.calls.length).toBeGreaterThan(initialCalls);
});

test("unmount closes SSE and clears polling", async () => {
  render(<FlightBoard />);
  await act(async () => {});
  const events = FakeEventSource.instances[0];

  await act(async () => {
    events.onerror?.();
  });
  cleanup();
  expect(events.closed).toBe(true);

  const callsAtUnmount = requestMock.mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2200);
  });
  expect(requestMock).toHaveBeenCalledTimes(callsAtUnmount);
});

test("a delayed older GET cannot overwrite a newer mutation", async () => {
  vi.useRealTimers();
  const scheduled = {
    id: "flight-1",
    aircraftId: "a1",
    originId: "LAX",
    destinationId: "SFO",
    departsAt: "2026-12-07T14:30:00.000Z",
    arrivesAt: "2026-12-07T15:52:00.000Z",
    status: "scheduled",
    version: 1,
  };
  const cancelled = {
    ...scheduled,
    status: "cancelled",
    version: 2,
  };
  let getCalls = 0;
  let resolveDelayed: ((value: unknown) => void) | undefined;

  requestMock.mockImplementation((path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (path === "/api/flights" && method === "GET") {
      getCalls++;
      if (getCalls === 1) {
        return Promise.resolve({ status: 200, body: [scheduled] });
      }
      if (getCalls === 2) {
        return new Promise((resolve) => {
          resolveDelayed = resolve as (value: unknown) => void;
        });
      }
      return Promise.resolve({ status: 200, body: [cancelled] });
    }
    if (path === "/api/flights/flight-1" && method === "PATCH") {
      return Promise.resolve({ status: 200, body: cancelled });
    }
    return Promise.resolve({ status: 200, body: [] });
  });

  render(<FlightBoard />);
  await waitFor(() =>
    expect(screen.getByRole("table", { name: "Flights" })).toBeTruthy(),
  );
  await waitFor(() => expect(screen.getByText("Scheduled")).toBeTruthy());

  const events = FakeEventSource.instances[0];
  await act(async () => {
    events.onopen?.();
  });
  await waitFor(() => expect(getCalls).toBe(2));

  const row = screen.getByRole("row", { name: /RB-101.*LAX.*SFO.*Scheduled/i });
  await userEvent.setup().click(within(row).getByRole("button", { name: "Cancel flight" }));
  await waitFor(() => expect(screen.getByText("Cancelled")).toBeTruthy());

  await act(async () => {
    resolveDelayed?.({
      status: 200,
      body: [scheduled],
    });
  });
  await waitFor(() => expect(screen.getByText("Cancelled")).toBeTruthy());
});
