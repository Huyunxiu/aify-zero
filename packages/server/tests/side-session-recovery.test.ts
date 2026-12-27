/**
 * An answered approval in a Side Session, recovered at boot.
 *
 * A Side Session holds its own approvals, so a new process must continue it the
 * same way it continues a top-level session (ADR 0059). The seed is the state a
 * run left: the call was answered, the answer is on the step, and no run is
 * live. The evidence is the file the approved call writes.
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
const HOST = "recovery-host";
const SIDE = "recovery-side";
const TURN = "turn-a1";
const STEP = "step-1";
const APPROVAL = "app-1";
const CALL = "call-1";
/** The write the approval allowed; the file on disk is the evidence of the call. */
const WRITTEN = "written.txt";
const CONTENT = "approved write\n";

let dir: string;
let projectDir: string;
let db: Database;
let store: SQLiteStore;
let provider: FakeProvider;

/** A waiting assistant turn: a text part and one `write-file` call asking. */
const waitingTurn = (): AgentTurn<AgentToolSet> =>
  ({
    content: [
      {
        content: [
          {
            createdAt: 1,
            state: "done",
            text: "I need to write a file.",
            type: "text",
          },
          {
            approval: { createdAt: 1, id: APPROVAL },
            input: { content: CONTENT, path: WRITTEN },
            state: "approval-requested",
            toolCallId: CALL,
            type: "tool-write-file",
          },
        ],
        createdAt: 1,
        completedAt: 2,
        id: STEP,
        request: {
          approvalPolicy: "edit",
          model: MODEL.modelId,
          providerId: MODEL.providerId,
        },
        status: "done",
        type: "assistant",
        usage: {
          inputTokenDetails: {
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            noCacheTokens: 60,
          },
          inputTokens: 60,
          outputTokenDetails: { reasoningTokens: 0, textTokens: 40 },
          outputTokens: 40,
          totalTokens: 100,
        },
      },
    ],
    createdAt: 1,
    completedAt: 2,
    id: TURN,
    status: "wait_review",
    type: "assistant",
  }) as never;

function runner(): AgentRunner {
  return createAgentRunner({
    store: store as unknown as AgentRunnerStore,
    resolveHost: ({ sessionId }) => ({
      projectDirs: [projectDir],
      resolveModel: (ref) => ({
        apiKey: "test-key",
        baseURL: provider.baseURL,
        name: "test-provider",
        protocol: "chat-completions",
        ref,
      }),
      sandbox: createHostSandbox({
        id: sessionId,
        projectDirs: [projectDir],
        sessionDir: path.join(dir, "sessions", sessionId),
      }),
      sessionDir: path.join(dir, "sessions", sessionId),
    }),
  });
}

/** Record the state the last run left: the host, the side, and a waiting turn. */
async function seedWaitingTurn(): Promise<void> {
  await store.saveSession({
    approvalPolicy: "edit",
    botId: "default",
    id: HOST,
    metadata: {},
    title: "host",
  });
  await store.saveSession({
    approvalPolicy: "edit",
    botId: "default",
    id: SIDE,
    kind: "side",
    lastPayload: { model: MODEL },
    metadata: {},
    parentSessionId: HOST,
    title: "side",
  });
  await store.saveTurn({
    content: {
      content: [
        {
          content: [{ createdAt: 1, text: "write the file", type: "text" }],
          createdAt: 1,
          id: "turn-u1-step",
          status: "done",
          type: "user",
        },
      ],
      createdAt: 1,
      id: "turn-u1",
      status: "done",
      type: "user",
    } as never,
    createdAt: new Date(1),
    id: "turn-u1",
    metadata: {},
    sessionId: SIDE,
    type: "user",
  });
  await store.saveTurn(
    {
      content: waitingTurn(),
      createdAt: new Date(1),
      id: TURN,
      metadata: {},
      parentId: "turn-u1",
      sessionId: SIDE,
      type: "assistant",
    },
    { head: true }
  );
  // The row the run left: the turn waits, and no stream marker points at it.
  await db
    .update(session_table)
    .set({ activeHeadId: TURN, activeStreamId: null, status: "wait_review" })
    .where(eq(session_table.id, SIDE));
}

const approval = () => ({
  approvalId: APPROVAL,
  approved: true,
  createdAt: 3,
  id: CALL,
  stepId: STEP,
  turnId: TURN,
  type: "tool.approval-response" as const,
});

const written = () => path.join(projectDir, WRITTEN);

/** Write the answer, then die before the call runs: the boot case. */
async function crashBeforeRun(): Promise<void> {
  const crashed = createAgentRunner({
    store: store as unknown as AgentRunnerStore,
    resolveHost: () => Promise.reject(new Error("process died")),
  });
  await expect(
    crashed.resume({
      approvals: [approval()],
      model: MODEL,
      sessionId: SIDE,
    })
  ).rejects.toThrow("process died");
  await crashed.shutdown();
}

describe("an answered approval in a Side Session at boot", () => {
  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "aify-side-recovery-"));
    projectDir = path.join(dir, "project");
    db = createDb({ url: `file:${path.join(dir, "test.db")}` });
    await migrateDb(db);
    store = new SQLiteStore(db);
    provider = await startFakeProvider({
      scenario: {
        name: "side-recovery",
        rules: [{ answer: "The file is written." }],
      },
    });
  });

  afterEach(async () => {
    await provider.close();
    closeDb(db);
    rmSync(dir, { force: true, recursive: true });
  });

  test("a new process continues the answered call of a side session", async () => {
    await seedWaitingTurn();
    await crashBeforeRun();

    // The record: the side turn still waits, and the answer is on its step.
    const branch = await store.getBranchTurns(SIDE);
    expect(branch.at(-1)?.content.status).toBe("wait_review");

    const booted = runner();
    try {
      const report = await booted.start();
      expect(report.failures).toStrictEqual([]);

      await vi.waitFor(() => expect(existsSync(written())).toBeTruthy(), {
        interval: 50,
        timeout: 15_000,
      });
      expect(readFileSync(written(), "utf-8")).toBe(CONTENT);

      await vi.waitFor(
        async () => {
          const row = await store.getSessionById(SIDE);
          expect(row?.status).toBe("done");
        },
        { interval: 50, timeout: 15_000 }
      );
    } finally {
      await booted.shutdown();
    }
  });
});
