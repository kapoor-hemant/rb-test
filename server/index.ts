// Starts the server. PROVIDED - DO NOT MODIFY.
//   PORT      port to listen on (default 3001; 0 picks a free one)
//   DATA_DIR  folder of the database file (default ./data); delete it to start from scratch
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import express, { type ErrorRequestHandler } from "express";
import { openDatabase } from "./database.ts";
import { createFlightsRouter } from "./flights.ts";

const port = Number(process.env.PORT ?? 3001);
const dataDir = process.env.DATA_DIR ?? "data";

mkdirSync(dataDir, { recursive: true });
const schema = readFileSync(join(import.meta.dirname, "schema.sql"), "utf8");
const db = openDatabase(join(dataDir, "dispatch.db"), schema);

const app = express();
const server = createServer(app);
app.use(express.json());
app.use("/api/flights", createFlightsRouter(db, server));

const handleError: ErrorRequestHandler = (error, _request, response, next) => {
  if (response.headersSent) return next(error);
  if (error.type === "entity.parse.failed") {
    response.status(400).json({
      error: {
        code: "invalid_request",
        message: "The body is not valid JSON",
      },
    });
    return;
  }
  console.error(error);
  response
    .status(500)
    .json({ error: { code: "internal", message: "Something went wrong" } });
};
app.use(handleError);

server.listen(port, () => {
  const { port: actualPort } = server.address() as AddressInfo;
  console.log(`Server listening on http://localhost:${actualPort}`);
});
