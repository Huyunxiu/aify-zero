/**
 * A file database runs in WAL.
 *
 * WAL is what lets a reader see the last commit while another connection writes.
 * It is a property of the file, not of the process: the first open writes it into
 * the header, and every later open keeps it.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeDb, createDb, migrateDb } from "../src/index.js";
import { applyJournalMode } from "../src/journal-mode.js";

let directory: string;

const fileUrl = (): string => `file:${path.join(directory, "app.db")}`;

/** The journal mode the connection reports for the file it has open. */
const journalMode = async (
  db: ReturnType<typeof createDb>
): Promise<string> => {
  const result = await db.$client.execute("PRAGMA journal_mode");
  const mode = result.rows[0]?.journal_mode;

  return typeof mode === "string" ? mode.toLowerCase() : "";
};

describe("the journal mode of a database", () => {
  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), "aify-journal-"));
  });

  afterEach(() => {
    rmSync(directory, { force: true, recursive: true });
  });

  describe("for a file", () => {
    it("is WAL after the migrations prepared it", async () => {
      const db = createDb({ url: fileUrl() });

      try {
        await migrateDb(db);

        await expect(journalMode(db)).resolves.toBe("wal");
      } finally {
        closeDb(db);
      }
    });

    it("stays WAL when the next process opens it", async () => {
      const url = fileUrl();
      const first = createDb({ url });

      await migrateDb(first);
      closeDb(first);

      const second = createDb({ url });

      try {
        // No migration runs here: the mode came from the file, not from this open.
        await expect(journalMode(second)).resolves.toBe("wal");
      } finally {
        closeDb(second);
      }
    });
  });

  describe("for an in-memory database", () => {
    it("stays its own and does not fail", async () => {
      const db = createDb({ url: ":memory:" });

      try {
        await migrateDb(db);

        await expect(journalMode(db)).resolves.toBe("memory");
      } finally {
        closeDb(db);
      }
    });
  });
});

/** What a client returns for `PRAGMA journal_mode`. */
type JournalAnswer = { rows: { journal_mode: string }[] };

interface FakeDatabase {
  readonly client: Client;
  readonly execute: ReturnType<typeof vi.fn>;
}

/** A client that answers the journal pragma, and nothing else. */
const fakeClient = (
  protocol: Client["protocol"],
  journal: string
): FakeDatabase => {
  const execute = vi.fn<() => Promise<JournalAnswer>>(() =>
    Promise.resolve({ rows: [{ journal_mode: journal }] })
  );

  return { client: { execute, protocol } as unknown as Client, execute };
};

describe("applying the journal mode", () => {
  it("asks a file database for WAL", async () => {
    const { client, execute } = fakeClient("file", "wal");

    await applyJournalMode(client);

    expect(execute).toHaveBeenCalledWith("PRAGMA journal_mode = WAL");
  });

  it("accepts an in-memory database", async () => {
    const { client } = fakeClient("file", "memory");

    await expect(applyJournalMode(client)).resolves.toBeUndefined();
  });

  it("stops when a file cannot use WAL", async () => {
    const { client } = fakeClient("file", "delete");

    await expect(applyJournalMode(client)).rejects.toThrow(/cannot use WAL/u);
  });

  it("leaves a remote database alone", async () => {
    const { client, execute } = fakeClient("http", "wal");

    await applyJournalMode(client);

    expect(execute).not.toHaveBeenCalled();
  });
});
