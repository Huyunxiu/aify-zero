/**
 * A read must not wait for an open write transaction.
 *
 * libsql gives a transaction its own connection and opens another one for the
 * statements that follow. With WAL, a read on that other connection sees the last
 * commit and never blocks. The FIFO queue that guards writes must therefore let
 * reads through — but must still hold every write, because a write that runs next
 * to a transaction takes the same lock file and gets `SQLITE_BUSY`.
 *
 * The queue also keeps in-memory databases working: a second connection to
 * `:memory:` is a different, empty database. `concurrentReads` is off there.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createClient } from "@libsql/client";
import type { Client, InStatement } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { closeDb, createDb, migrateDb } from "../src/index.js";
import { applyJournalMode } from "../src/journal-mode.js";
import { serializeClient } from "../src/serialize-client.js";

let directory: string;

const insertHeld: InStatement = {
  args: ["held"],
  sql: "INSERT INTO note (body) VALUES (?)",
};

const insertLater: InStatement = {
  args: ["later"],
  sql: "INSERT INTO note (body) VALUES (?)",
};

/** A WAL file database with one empty table and a serialized client in front. */
const openFile = async (concurrentReads: boolean): Promise<Client> => {
  const raw = createClient({ url: `file:${path.join(directory, "app.db")}` });
  const client = serializeClient(raw, { concurrentReads });

  await applyJournalMode(client);
  await client.execute("CREATE TABLE note (id INTEGER PRIMARY KEY, body TEXT)");

  return client;
};

/** Resolves to true when the promise settles before the deadline. */
const settlesWithin = async (
  promise: Promise<unknown>,
  milliseconds: number
): Promise<boolean> => {
  const settled = promise.then(
    () => true,
    () => true
  );
  const deadline = new Promise<boolean>((resolve) => {
    setTimeout(() => {
      resolve(false);
    }, milliseconds);
  });

  return await Promise.race([settled, deadline]);
};

/** The read, or a failure that says it waited for the writer. */
const readWithoutWaiting = async (client: Client) => {
  const read = client.execute("SELECT count(*) AS n FROM note");

  if (!(await settlesWithin(read, 500))) {
    throw new Error("the read waited for the open transaction");
  }

  return await read;
};

describe("a read next to a write transaction", () => {
  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), "aify-serialize-"));
  });

  afterEach(() => {
    rmSync(directory, { force: true, recursive: true });
  });

  it("answers at once when concurrent reads are on", async () => {
    const client = await openFile(true);

    try {
      const transaction = await client.transaction();

      await transaction.execute(insertHeld);

      const result = await readWithoutWaiting(client);

      // The read sees the last commit, not the row the open transaction holds.
      expect(result.rows[0]?.n).toBe(0);

      await transaction.rollback();
    } finally {
      client.close();
    }
  });

  it("holds a write until the open transaction ends", async () => {
    const client = await openFile(true);

    try {
      const transaction = await client.transaction();

      await transaction.execute(insertHeld);

      const write = client.execute(insertLater);

      // A second connection cannot write while the transaction holds the lock.
      await expect(settlesWithin(write, 200)).resolves.toBeFalsy();

      await transaction.rollback();

      // It runs once the transaction ends. It must not fail with SQLITE_BUSY.
      await expect(write).resolves.toBeDefined();
    } finally {
      client.close();
    }
  });

  it("waits its turn when concurrent reads are off", async () => {
    const client = await openFile(false);

    try {
      const transaction = await client.transaction();

      await transaction.execute(insertHeld);

      const read = client.execute("SELECT count(*) AS n FROM note");

      await expect(settlesWithin(read, 200)).resolves.toBeFalsy();

      await transaction.rollback();

      // The queued read runs after the rollback, so it sees no row.
      const result = await read;

      expect(result.rows[0]?.n).toBe(0);
    } finally {
      client.close();
    }
  });

  it("passes the read through a handle from createDb", async () => {
    const db = createDb({ url: `file:${path.join(directory, "app.db")}` });

    try {
      await migrateDb(db);
      await db.$client.execute(
        "CREATE TABLE note (id INTEGER PRIMARY KEY, body TEXT)"
      );

      const transaction = await db.$client.transaction();

      await transaction.execute(insertHeld);

      const read = db.$client.execute("SELECT count(*) AS n FROM note");

      await expect(settlesWithin(read, 500)).resolves.toBeTruthy();

      await transaction.rollback();
    } finally {
      closeDb(db);
    }
  });
});
