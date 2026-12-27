/**
 * A real run against the fake provider, read back from the record.
 *
 * The seam is the storage port: the run itself is real (one model stream, one
 * turn loop, the SQLite store), and the assertions are the promises of the
 * design — the rows equal what the record rebuilds, the run is paired, and every
 * step carries the inputs of its call.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { TurnRecord } from "@workspace/agent/store";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider } from "@workspace/agent/testing";
import { turn_table } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import type { AppRouterClient } from "../src/routers/index";
import type { SQLiteStore } from "../src/storage/sqlite-store";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

let server: TestServer;
let fakeProvider: FakeProvider;
let client: AppRouterClient;
let store: SQLiteStore;

const TEST_MODEL = { providerId: "test-provider", modelId: "test-model" };
const SESSION = "record-run-session";

/** A row without the field that describes when it was last written. */
function comparable(turn: TurnRecord) {
  const { updatedAt: _updatedAt, ...rest } = turn;
  return rest;
}

describe("a run against the fake provider", () => {
  beforeAll(async () => {
    fakeProvider = await startFakeProvider({ scenario: "outbox" });
    server = await createTestServer("aify-record-run-");
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
    ({ store } = server.runtime);

    await client.setting.update({
      providers: [
        {
          id: TEST_MODEL.providerId,
          name: "Test",
          protocol: "chat-completions",
          baseURL: fakeProvider.baseURL,
          apiKey: "test",
          active: true,
          models: [{ id: TEST_MODEL.modelId, name: "Test", active: true }],
        },
      ],
    });
  });

  afterAll(async () => {
    try {
      await server.close();
    } finally {
      await fakeProvider.close();
    }
  });

  test("rebuilds the settled run from its record, with its inputs", async () => {
    const now = Date.now();
    await client.session.createSession({
      sessionId: SESSION,
      model: TEST_MODEL,
      turns: [
        {
          id: "u1",
          type: "user",
          createdAt: now,
          status: "done",
          content: [
            {
              id: "u1-step",
              type: "user",
              createdAt: now,
              status: "done",
              content: [{ type: "text", text: "hello", createdAt: now }],
            },
          ],
        },
      ],
    });

    await vi.waitFor(
      async () => {
        const session = await store.getSessionById(SESSION);
        if (session?.status !== "done") {
          throw new Error(`the run is not settled yet: ${session?.status}`);
        }
      },
      { interval: 50, timeout: 15_000 }
    );

    const rows = await store.getBranchTurns(SESSION);
    const answer = rows.at(-1);
    const step = answer?.content.content.find(
      (entry) => entry.type === "assistant"
    );
    if (step?.type !== "assistant") {
      throw new Error("the run wrote no assistant step");
    }

    // Every model step carries the facts of its call.
    expect(step.request).toMatchObject({
      model: TEST_MODEL.modelId,
      providerId: TEST_MODEL.providerId,
      approvalPolicy: "edit",
    });
    expect([
      /^[a-f0-9]{64}$/u.test(step.request.prompt.sha256),
      /^[a-f0-9]{64}$/u.test(step.request.tools.sha256),
      step.request.sections.length > 0,
    ]).toStrictEqual([true, true, true]);

    // The prompt and tool bodies are stored once, by digest, beside the session.
    const requestsDir = path.join(
      server.dataDir,
      "sessions",
      SESSION,
      "requests"
    );
    expect(
      [step.request.prompt, step.request.tools].map((body) => {
        const bytes = readFileSync(path.join(requestsDir, body.sha256));
        return {
          bytes: bytes.byteLength,
          digest: createHash("sha256").update(bytes).digest("hex"),
        };
      })
    ).toStrictEqual([
      { bytes: step.request.prompt.bytes, digest: step.request.prompt.sha256 },
      { bytes: step.request.tools.bytes, digest: step.request.tools.sha256 },
    ]);

    // The run is paired: one start, one end. Each turn settles once, even
    // though the closing path writes the header and the changed turn.
    const events = await store.listSessionEvents({ sessionId: SESSION });
    const settlesPerTurn = new Map<string, number>();
    for (const event of events) {
      if (event.type === "turn.settle" && event.turnId) {
        settlesPerTurn.set(
          event.turnId,
          (settlesPerTurn.get(event.turnId) ?? 0) + 1
        );
      }
    }
    expect({
      start: events.filter((event) => event.type === "run.start").length,
      end: events.filter((event) => event.type === "run.end").length,
      everyTurnSettledOnce: [...settlesPerTurn.values()].every(
        (count) => count === 1
      ),
    }).toStrictEqual({ start: 1, end: 1, everyTurnSettledOnce: true });

    // The rows are a read model. Delete them; the record still rebuilds.
    await server.db.delete(turn_table).where(eq(turn_table.sessionId, SESSION));

    const rebuilt = await store.rebuildTurns(SESSION);

    expect({
      turns: rebuilt.map(comparable),
      summaries: rebuilt.map((turn) => turn.summary),
    }).toStrictEqual({
      turns: rows.map(comparable),
      summaries: rows.map((turn) => turn.summary),
    });
  }, 30_000);
});
