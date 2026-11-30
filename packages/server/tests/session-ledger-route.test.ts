/**
 * The session ledger route: the real app, the real database, and the real files.
 *
 * The reader and the projection have their own cases in `packages/agent/tests`. This proves
 * the one seam those cannot reach: the route answers from the file on disk, honors `from`
 * and `limit`, and refuses a session that was deleted.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

let server: TestServer;

/** The ledger file the route must read, at the path the app derives from `dataDir`. */
function ledgerOf(sessionId: string): string {
  return path.join(server.dataDir, "sessions", sessionId, "ledger.jsonl");
}

/**
 * Three records, written by hand.
 *
 * Hand-written on purpose: a case that used the recorder would pass even if the format and
 * the reader had drifted together.
 */
const RECORDS = [
  {
    line: 1,
    v: 1,
    at: 1000,
    epoch: "e1",
    type: "note.process",
    pid: 413,
    appVersion: "0.4.1",
  },
  {
    line: 2,
    v: 1,
    at: 1001,
    epoch: "e1",
    type: "stream.run.start",
    streamId: "k1",
  },
  {
    line: 3,
    v: 1,
    at: 1002,
    epoch: "e1",
    type: "stream.run.end",
    streamId: "k1",
  },
];

function writeLedger(sessionId: string): void {
  const file = ledgerOf(sessionId);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    `${RECORDS.map((row) => JSON.stringify(row)).join("\n")}\n`
  );
}

describe("the ledger route", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-session-ledger-");
  });

  afterAll(async () => {
    await server.close();
  });

  test("answers from the file, in the order the file holds", async () => {
    await server.runtime.store.saveSession({
      id: "s1",
      title: "Ledger",
      metadata: {},
    });
    writeLedger("s1");

    const read = await server.client.session.streamSessionLedger({
      sessionId: "s1",
    });

    expect(read.records.map((record) => record.type)).toStrictEqual([
      "note.process",
      "stream.run.start",
      "stream.run.end",
    ]);
    expect(read.records.map((record) => record.line)).toStrictEqual([1, 2, 3]);
    expect(read.next).toBeNull();
  });

  test("honors a page and names the next line", async () => {
    const read = await server.client.session.streamSessionLedger({
      sessionId: "s1",
      from: 2,
      limit: 1,
    });

    expect(read.records.map((record) => record.line)).toStrictEqual([2]);
    expect(read.next).toBe(3);
  });

  test("refuses a session that was deleted", async () => {
    await server.runtime.store.saveSession({
      id: "s2",
      title: "Gone",
      metadata: {},
    });
    writeLedger("s2");
    await server.client.session.deleteSession({ sessionId: "s2" });

    await expect(
      server.client.session.streamSessionLedger({ sessionId: "s2" })
    ).rejects.toThrow(/not found/u);
  });

  test("answers a session with no ledger with nothing", async () => {
    await server.runtime.store.saveSession({
      id: "s3",
      title: "Empty",
      metadata: {},
    });

    const read = await server.client.session.streamSessionLedger({
      sessionId: "s3",
    });

    expect(read.records).toStrictEqual([]);
    expect(read.tailTruncated).toBeFalsy();
  });
});
