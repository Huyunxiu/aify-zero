/**
 * The journal mode of the database file.
 *
 * `migrateDb` applies it, because that is the one step that every process runs
 * against a database before any query. `createDb` cannot: it is synchronous, and
 * `PRAGMA journal_mode` answers through a promise.
 */
import type { Client } from "@libsql/client";

/**
 * Put the database in WAL, or stop the process.
 *
 * WAL is what lets a reader see the last commit while another connection writes.
 * The serialized client depends on it: it lets reads run next to a transaction
 * instead of queueing them behind it (ADR-0054). Reads bypass the queue because the
 * URL names a file, so the promise "a file database is in WAL" must hold after this
 * function returns. A file that cannot use WAL gets an error, not a quiet fallback.
 *
 * The mode lives in the file header, so the first open sets it and later opens keep
 * it. An in-memory database answers `memory` and needs nothing. A remote database
 * keeps its own storage settings and is not ours to change.
 *
 * `synchronous` and `busy_timeout` are deliberately absent. They belong to a
 * connection, and libsql opens a new connection for the statements that follow a
 * transaction; a value set here would stop applying after the first transaction
 * without anybody noticing. The queue in `serialize-client.ts` keeps two writers
 * apart instead.
 *
 * @param client - The client of a database handle.
 */
export async function applyJournalMode(client: Client): Promise<void> {
  if (client.protocol !== "file") {
    return;
  }

  const result = await client.execute("PRAGMA journal_mode = WAL");
  const reported: unknown = result.rows[0]?.journal_mode;
  const mode = typeof reported === "string" ? reported.toLowerCase() : "";

  if (mode === "wal" || mode === "memory") {
    return;
  }

  throw new Error(
    `The database file cannot use WAL (journal mode is "${mode}"). Put the file on a local disk: WAL does not work on a network share.`
  );
}
