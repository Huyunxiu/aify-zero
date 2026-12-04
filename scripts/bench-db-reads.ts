/**
 * Measure a read that runs while another connection writes (ADR-0054).
 *
 * The two cases differ in one switch: whether a `select` waits for the write queue
 * or goes to the second connection. `vp run db:bench` writes two throwaway database
 * files under the system temp directory and removes them.
 */
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createClient } from "@libsql/client";

import { applyJournalMode } from "../packages/db/src/journal-mode.js";
import { serializeClient } from "../packages/db/src/serialize-client.js";

const TRANSACTIONS = 40;
const ROWS_PER_TRANSACTION = 10;

interface Report {
  readonly mode: string;
  readonly reads: number;
  readonly p50: string;
  readonly p99: string;
  readonly max: string;
}

const percentile = (sorted: readonly number[], share: number): string => {
  const index = Math.min(sorted.length - 1, Math.floor(share * sorted.length));
  const value = sorted[index] ?? 0;

  return `${value.toFixed(2)} ms`;
};

const measure = async (concurrentReads: boolean): Promise<Report> => {
  const file = path.join(tmpdir(), `aify-bench-${String(concurrentReads)}.db`);

  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(`${file}${suffix}`, { force: true });
  }

  const raw = createClient({ url: `file:${file}` });
  const client = serializeClient(raw, { concurrentReads });

  await applyJournalMode(client);
  await client.execute("CREATE TABLE note (id INTEGER PRIMARY KEY, body TEXT)");

  const latencies: number[] = [];
  const state = { writing: true };

  const writer = (async () => {
    for (let index = 0; index < TRANSACTIONS; index++) {
      const transaction = await client.transaction();

      for (let row = 0; row < ROWS_PER_TRANSACTION; row++) {
        await transaction.execute({
          args: [`row-${String(row)}`],
          sql: "INSERT INTO note (body) VALUES (?)",
        });
      }

      await transaction.commit();
    }

    state.writing = false;
  })();

  const reader = (async () => {
    while (state.writing) {
      const startedAt = performance.now();

      await client.execute("SELECT count(*) AS n FROM note");

      latencies.push(performance.now() - startedAt);
    }
  })();

  await Promise.all([writer, reader]);
  client.close();

  latencies.sort((left, right) => left - right);

  return {
    max: percentile(latencies, 1),
    mode: concurrentReads ? "read passes" : "read queues",
    p50: percentile(latencies, 0.5),
    p99: percentile(latencies, 0.99),
    reads: latencies.length,
  };
};

console.log(await measure(false));
console.log(await measure(true));
