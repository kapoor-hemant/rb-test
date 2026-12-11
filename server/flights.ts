// YOUR CODE: the flights API (mounted at /api/flights).
import type { Server } from "node:http";
import { Router } from "express";
import type { Database } from "./database.ts";

/** `server` is only there in case your Part C needs it. */
export function createFlightsRouter(_db: Database, _server: Server): Router {
  const router = Router();

  router.get("/", async (_request, response) => {
    response.status(501).end();
  });

  router.post("/", async (_request, response) => {
    response.status(501).end();
  });

  router.patch("/:id", async (_request, response) => {
    response.status(501).end();
  });

  return router;
}
