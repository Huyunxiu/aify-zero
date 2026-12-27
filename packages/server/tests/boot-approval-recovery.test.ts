/**
 * An answered approval that never ran: the turn stays in `wait_review`, and startup
 * recovery continues it.
 *
 * Five cases share one seed: a run asked for an approval, and the turn settled in
 * `wait_review`.
 *
 * - The control cases answer the approval with `resume`. The approved call then
 *   runs and the file appears on disk, which is what proves the loop works and that
 *   the file is the evidence of that call.
 * - The refusal control is the invariant to keep: a refused call settles the turn as
 *   it does today, and the turn does not wait because it holds an `approval-responded`
 *   part too.
 * - The three ending windows write the answer, then stop the run before it executes
 *   the call (no stream marker / the row says `error` / the run claimed the stream).
 *   A new runner starts after each one, and the approved call must run anyway.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createAgentRunner } from "@workspace/agent";
import type {
  AgentRunner,
  AgentRunnerStore,
  AgentToolSet,
} from "@workspace/agent";
import type { AgentTurn } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider } from "@workspace/agent/testing";
import { closeDb, createDb, migrateDb, session_table } from "@workspace/db";
import type { Database } from "@workspace/db";
import { createHostSandbox } from "@workspace/sandbox";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { SQLiteStore } from "../src/storage/sqlite-store.js";

const MODEL = { providerId: "test-provider", modelId: "test-model" } as const;
const SESSION = "approval-recovery";
const TURN = "turn-a1";
const STEP = "step-1";
const APPROVAL = "app-1";
const CALL = "call-1";
/** The write the approval allowed. Its file on disk is the evidence of the call. */
const WRITTEN = "written.txt";
const CONTENT = "approved write\n";

let dir: string;
let projectDir: string;
let db: Database;
let store: SQLiteStore;
let provider: FakeProvider;

/** A waiting assistant turn: one text part, and one `write-file` call asking. */
const waitingTurn = (): AgentTurn<AgentToolSet> =>
  ({
    id: TURN,
    type: "assistant",
    createdAt: 1,
    completedAt: 2,
    status: "wait_review",
    content: [
      {
        id: STEP,
        type: "assistant",
        createdAt: 1,
        completedAt: 2,
        status: "done",
        request: {
          model: MODEL.modelId,
          providerId: MODEL.providerId,
          approvalPolicy: "edit",
        },
        usage: {
          inputTokens: 60,
          inputTokenDetails: {
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            noCacheTokens: 60,
          },
          outputTokens: 40,
          outputTokenDetails: { reasoningTokens: 0, textTokens: 40 },
          totalTokens: 100,
        },
        metadata: {
          performance: {
            effectiveOutputTokensPerSecond: 40,
            outputTokensPerSecond: 40,
            inputTokensPerSecond: undefined,
            effectiveTotalTokensPerSecond: 40,
            stepTimeMs: 1000,
            responseTimeMs: 900,
            toolExecutionMs: {},
            timeToFirstOutputMs: 100,
          },
        },
        content: [
          {
            type: "text",
            text: "I need to write a file.",
            state: "done",
            createdAt: 1,
          },
          {
            type: "tool-write-file",
            toolCallId: CALL,
            state: "approval-requested",
            input: { path: WRITTEN, content: CONTENT },
            approval: { id: APPROVAL, createdAt: 1 },
          },
        ],
      },
    ],
  }) as never;

function runner(): AgentRunner {
  return createAgentRunner({
    store: store as unknown as AgentRunnerStore,
    resolveHost: ({ sessionId }) => ({
      resolveModel: (ref) => ({
        ref,
        name: "test-provider",
        protocol: "chat-completions",
        baseURL: provider.baseURL,
        apiKey: "test-key",
      }),
      projectDirs: [projectDir],
      sessionDir: path.join(dir, "sessions", sessionId),
      sandbox: createHostSandbox({
        id: sessionId,
        projectDirs: [projectDir],
        sessionDir: path.join(dir, "sessions", sessionId),
      }),
    }),
  });
}

/** Record the state the waiting run left: the call asks, the turn waits. */
async function seedWaitingTurn(): Promise<void> {
  await store.saveSession({
    id: SESSION,
    title: "approval recovery",
    metadata: {},
    botId: "default",
    approvalPolicy: "edit",
    lastPayload: { model: MODEL },
  });
  await store.saveTurn({
    id: "turn-u1",
    sessionId: SESSION,
    type: "user",
    metadata: {},
    createdAt: new Date(1),
    content: {
      id: "turn-u1",
      type: "user",
      createdAt: 1,
      status: "done",
      content: [
        {
          id: "turn-u1-step",
          type: "user",
          createdAt: 1,
          status: "done",
          content: [{ type: "text", text: "write the file", createdAt: 1 }],
        },
      ],
    } as never,
  });
  await store.saveTurn(
    {
      id: TURN,
      sessionId: SESSION,
      type: "assistant",
      metadata: {},
      parentId: "turn-u1",
      createdAt: new Date(1),
      content: waitingTurn(),
    },
    { head: true }
  );
  // The row the last run left: the turn waits, and no stream marker points at it.
  await db
    .update(session_table)
    .set({ activeHeadId: TURN, status: "wait_review", activeStreamId: null })
    .where(eq(session_table.id, SESSION));
}

const approval = (approved = true) => ({
  type: "tool.approval-response" as const,
  id: CALL,
  turnId: TURN,
  stepId: STEP,
  approvalId: APPROVAL,
  approved,
  createdAt: 3,
});

const written = () => path.join(projectDir, WRITTEN);

/** The one question: did this answer really run? */
const theCallRan = () =>
  vi.waitFor(() => expect(existsSync(written())).toBeTruthy());

/** An answer the dead process left: written onto the step, with no run after it. */
async function crashBeforeRun(): Promise<void> {
  const crashed = createAgentRunner({
    store: store as unknown as AgentRunnerStore,
    resolveHost: () => Promise.reject(new Error("process died")),
  });
  await expect(
    crashed.resume({
      sessionId: SESSION,
      approvals: [approval()],
      model: MODEL,
    })
  ).rejects.toThrow("process died");
  await crashed.shutdown();
}

describe("an answered approval at boot", () => {
  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "aify-approval-recovery-"));
    projectDir = path.join(dir, "project");
    db = createDb({ url: `file:${path.join(dir, "test.db")}` });
    await migrateDb(db);
    store = new SQLiteStore(db);
    provider = await startFakeProvider({
      scenario: {
        name: "approval-recovery",
        rules: [
          {
            answer: "The file is written.",
            usage: { inputTokens: 200, outputTokens: 50 },
          },
        ],
      },
    });
  });

  afterEach(async () => {
    await provider.close();
    closeDb(db);
    rmSync(dir, { recursive: true, force: true });
  });

  test("control: answering the approval runs the call", async () => {
    await seedWaitingTurn();
    const client = runner();
    try {
      await client.resume({
        sessionId: SESSION,
        approvals: [approval()],
        model: MODEL,
      });

      await theCallRan();
      expect(readFileSync(written(), "utf-8")).toBe(CONTENT);
    } finally {
      await client.shutdown();
    }
  });

  test("a resumed turn adds the calls on both sides of the wait", async () => {
    await seedWaitingTurn();
    const client = runner();
    try {
      await client.resume({
        sessionId: SESSION,
        approvals: [approval()],
        model: MODEL,
      });

      await theCallRan();
      await vi.waitFor(async () => {
        const turns = await store.getBranchTurns(SESSION);
        const answer = turns.find((turn) => turn.id === TURN)?.content;
        if (answer?.usage === undefined) {
          throw new Error("the resumed turn is not settled yet");
        }
      });

      const turns = await store.getBranchTurns(SESSION);
      const answer = turns.find((turn) => turn.id === TURN)?.content;

      // The held step spent 100 tokens before the wait; the answer after it
      // spent 250. The turn reports both, and its footprint is the last call.
      expect({
        contextTokens: answer?.contextTokens,
        stepCount: answer?.performance?.stepCount,
        usage: answer?.usage?.totalTokens,
      }).toStrictEqual({ contextTokens: 250, stepCount: 2, usage: 350 });
    } finally {
      await client.shutdown();
    }
  });

  test("a resumed turn's duration covers the wait for the approval", async () => {
    await seedWaitingTurn();

    const waitedFrom = Date.now();
    await new Promise((resolve) => {
      setTimeout(resolve, 400);
    });

    const client = runner();
    try {
      await client.resume({
        sessionId: SESSION,
        approvals: [approval()],
        model: MODEL,
      });

      await theCallRan();
      await vi.waitFor(async () => {
        const turns = await store.getBranchTurns(SESSION);
        const answer = turns.find((turn) => turn.id === TURN)?.content;
        if (answer?.usage === undefined) {
          throw new Error("the resumed turn is not settled yet");
        }
      });

      const turns = await store.getBranchTurns(SESSION);
      const performance = turns.find((turn) => turn.id === TURN)?.content
        ?.performance;
      if (performance === undefined) {
        throw new Error("the resumed turn states no performance");
      }

      const waited = Date.now() - waitedFrom;

      expect(performance.durationMs).toBeGreaterThanOrEqual(
        (performance.modelTimeMs ?? 0) + (performance.toolTimeMs ?? 0) + waited
      );
    } finally {
      await client.shutdown();
    }
  });

  test("control: a denied approval settles the turn, and writes nothing", async () => {
    await seedWaitingTurn();
    const client = runner();
    try {
      await client.resume({
        sessionId: SESSION,
        approvals: [approval(false)],
        model: MODEL,
      });

      await vi.waitFor(async () => {
        const row = await store.getSessionById(SESSION);
        expect(row?.status).not.toBe("wait_review");
      });
      expect(existsSync(written())).toBeFalsy();
    } finally {
      await client.shutdown();
    }
  });

  test("the answer survives a crash before the run starts", async () => {
    await seedWaitingTurn();
    await crashBeforeRun();

    // The record: the turn still waits, and the call reads `approval-responded`.
    const branch = await store.getBranchTurns(SESSION);
    expect(branch.at(-1)?.content.status).toBe("wait_review");

    // The new process starts. The approved call must run, and the session must run again.
    const booted = runner();
    try {
      const report = await booted.start();
      expect(report.failures).toStrictEqual([]);

      await theCallRan();
      await vi.waitFor(async () => {
        const row = await store.getSessionById(SESSION);
        expect(row?.status).toBe("done");
      });
    } finally {
      await booted.shutdown();
    }
  });

  test("the answer survives a run that ended as an error", async () => {
    await seedWaitingTurn();
    await crashBeforeRun();

    // A run ended the row as `error` on its own, and the turn kept the answer.
    await db
      .update(session_table)
      .set({ status: "error" })
      .where(eq(session_table.id, SESSION));

    const booted = runner();
    try {
      const report = await booted.start();
      expect(report.failures).toStrictEqual([]);

      await theCallRan();
    } finally {
      await booted.shutdown();
    }
  });

  test("the answer survives a crash after the run claimed the stream", async () => {
    await seedWaitingTurn();
    await crashBeforeRun();

    // The third window: the answer is written, the run is under way (the turn is back
    // to `streaming` and the stream marker is set), and the process died before the
    // step executed the call.
    const branch = await store.getBranchTurns(SESSION);
    const head = branch.at(-1);
    if (!head) {
      throw new Error("the seeded branch has no head turn");
    }
    await store.updateTurn(SESSION, TURN, {
      ...head.content,
      status: "streaming",
      completedAt: undefined,
    } as never);
    await store.startRun({
      sessionId: SESSION,
      runId: "stream-2",
      trigger: "approval",
      at: Date.now(),
      resume: { turnId: TURN, stepId: STEP, callIds: [CALL] },
    });
    await db
      .update(session_table)
      .set({ activeStreamId: "stream-2", status: "running" })
      .where(eq(session_table.id, SESSION));

    const booted = runner();
    try {
      await booted.start();
      await theCallRan();
    } finally {
      await booted.shutdown();
    }

    await vi.waitFor(async () => {
      const row = await store.getSessionById(SESSION);
      expect(row?.status).toBe("done");
    });
  });
});
