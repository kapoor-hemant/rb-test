// The database: SQLite in one file, behind an asynchronous interface. PROVIDED - DO NOT MODIFY.
//
// Every statement takes about 2 ms, as if the database were on another machine, so other requests
// run while yours waits. A statement that has finished survives a crash of the server; so does a
// transaction whose promise has resolved.
import { AsyncLocalStorage } from "node:async_hooks";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";

const ROUND_TRIP_MS = 2;

export type SqlValue = string | number | null;

export interface Queries {
  /** Runs a statement and returns its rows (SELECT, or RETURNING). */
  all<Row>(sql: string, ...params: SqlValue[]): Promise<Row[]>;
  /** Runs a statement and returns the number of rows it changed. */
  run(sql: string, ...params: SqlValue[]): Promise<number>;
}

export interface Database extends Queries {
  /**
   * Runs `work` in a transaction. No other statement or transaction runs until it ends. Commits when
   * `work` resolves; rolls back and rethrows when it rejects. Inside `work`, use only `tx`.
   */
  transaction<T>(work: (tx: Queries) => Promise<T>): Promise<T>;
}

export function openDatabase(file: string, schema: string): Database {
  const sqlite = new DatabaseSync(file);
  sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  sqlite.exec(schema);

  const now: Queries = {
    async all<Row>(sql: string, ...params: SqlValue[]) {
      await sleep(ROUND_TRIP_MS);
      return sqlite.prepare(sql).all(...params) as Row[];
    },
    async run(sql, ...params) {
      await sleep(ROUND_TRIP_MS);
      return Number(sqlite.prepare(sql).run(...params).changes);
    },
  };

  // Statements outside a transaction may overlap each other; a transaction runs alone.
  const insideTransaction = new AsyncLocalStorage<boolean>();
  let lastTransaction: Promise<unknown> = Promise.resolve();
  const running = new Set<Promise<unknown>>();

  async function statement<T>(work: () => Promise<T>): Promise<T> {
    if (insideTransaction.getStore())
      throw new Error("Inside transaction(), use the tx it gives you");
    for (let seen; seen !== lastTransaction; ) await (seen = lastTransaction);
    const result = work();
    const settled = result.catch(() => {});
    running.add(settled);
    void settled.then(() => running.delete(settled));
    return result;
  }

  return {
    all: (sql, ...params) => statement(() => now.all(sql, ...params)),
    run: (sql, ...params) => statement(() => now.run(sql, ...params)),
    transaction(work) {
      if (insideTransaction.getStore())
        throw new Error("transaction() cannot be nested");
      const previous = lastTransaction;
      const result = (async () => {
        await previous;
        await Promise.all(running);
        sqlite.exec("BEGIN IMMEDIATE");
        try {
          const value = await insideTransaction.run(true, () => work(now));
          sqlite.exec("COMMIT");
          return value;
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      })();
      lastTransaction = result.catch(() => {});
      return result;
    },
  };
}
