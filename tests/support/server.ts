// Runs your server for a test. PROVIDED - DO NOT MODIFY.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  ErrorBody,
  Flight,
  FlightChange,
  FlightRequest,
} from "../../shared/types.ts";

export interface Answer<Body> {
  status: number;
  body: Body;
}

export interface TestServer {
  url: string;
  list(): Promise<Flight[]>;
  book(
    request: Partial<FlightRequest>,
    key?: string,
  ): Promise<Answer<Flight & ErrorBody>>;
  change(id: string, change: FlightChange): Promise<Answer<Flight & ErrorBody>>;
  /** Kills the process without warning (SIGKILL), as a crash or a power cut would. */
  kill(): Promise<void>;
  /** Starts it again on the same database and address. */
  restart(): Promise<void>;
}

/** Starts your server in its own process, on an empty database. */
export async function startServer(): Promise<TestServer> {
  const env = {
    ...process.env,
    PORT: "0",
    DATA_DIR: mkdtempSync(join(tmpdir(), "dispatch-")),
  };
  const args = [
    "--experimental-sqlite",
    "--disable-warning=ExperimentalWarning",
    "--import",
    "tsx",
    "server/index.ts",
  ];
  let stopServer = async () => {};

  async function restart() {
    const child = spawn(process.execPath, args, {
      cwd: resolve(import.meta.dirname, "../.."),
      env,
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const exited = once(child, "exit");
    stopServer = async () => {
      child.kill("SIGKILL");
      await exited;
    };
    for (let attempt = 0; attempt < 200; attempt++) {
      if (child.exitCode !== null)
        throw new Error(`The server stopped while starting:\n${output}`);
      const port = /Server listening on http:\/\/localhost:(\d+)/.exec(
        output,
      )?.[1];
      if (port) {
        env.PORT = port; // the same one after a restart
        return;
      }
      await sleep(50);
    }
    await stopServer();
    throw new Error(`The server did not start within 10 s:\n${output}`);
  }

  async function send<Body>(
    method: string,
    path: string,
    body?: unknown,
    key?: string,
  ): Promise<Answer<Body>> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (key !== undefined) headers["Idempotency-Key"] = key;
    const response = await fetch(url + path, {
      method,
      headers,
      body: JSON.stringify(body),
    });
    const text = await response.text();
    try {
      return { status: response.status, body: JSON.parse(text) };
    } catch {
      throw new Error(
        `${method} ${path} answered ${response.status} without a JSON body: "${text.slice(0, 200)}"`,
      );
    }
  }

  await restart();
  const url = `http://127.0.0.1:${env.PORT}`;
  return {
    url,
    list: async () => (await send<Flight[]>("GET", "/api/flights")).body,
    book: (request, key = crypto.randomUUID()) =>
      send("POST", "/api/flights", request, key || undefined),
    change: (id, change) => send("PATCH", `/api/flights/${id}`, change),
    kill: () => stopServer(),
    restart,
  };
}
