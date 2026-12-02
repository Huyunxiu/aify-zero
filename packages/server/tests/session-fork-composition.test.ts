import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createAgentRunner } from "@workspace/agent";
import type { AgentRunnerStore, AgentToolSet } from "@workspace/agent";
import { unrecordedRequestOf } from "@workspace/agent-client";
import type { AgentAssistantStep, AgentTurn } from "@workspace/agent-client";
import { closeDb, createDb, migrateDb, turn_table } from "@workspace/db";
import type { Database } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { SQLiteStore } from "../src/storage/sqlite-store.js";
import {
  assistantStep,
  assistantTurn,
  userTurn,
} from "./helpers/compaction-fixtures.js";

let dir: string;
let db: Database;
let store: SQLiteStore;

/**
 * The runner and the store are written apart: the runner is in `@workspace/agent`
 * and the store is here. Nothing in either suite runs one on top of the other,
 * so this file is the only place where a real fork meets a real database.
 */
describe("fork through the runner and the real store", () => {
  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "aify-fork-"));
    db = createDb({ url: `file:${path.join(dir, "test.db")}` });
    await migrateDb(db);
    store = new SQLiteStore(db);
  });

  afterAll(() => {
    closeDb(db);
    rmSync(dir, { recursive: true, force: true });
  });

  test("writes one session row, no turn, and reads the branch through it", async () => {
    const sourceId = "compose-source";
    await store.saveSession({
      id: sourceId,
      title: "source",
      metadata: {},
      projectId: null,
    });
    await store.saveTurn(
      {
        id: "cu1",
        sessionId: sourceId,
        type: "user",
        metadata: {},
        content: userTurn("cu1", "hello"),
        createdAt: new Date(1),
      },
      { head: true }
    );
    await store.saveTurn(
      {
        id: "ca1",
        sessionId: sourceId,
        type: "assistant",
        metadata: {},
        parentId: "cu1",
        content: assistantTurn("ca1", [
          assistantStep("cs1", { text: "hi there" }),
        ]),
        createdAt: new Date(2),
      },
      { head: true }
    );

    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: () => Promise.reject(new Error("a fork starts no run")),
    });

    const { sessionId } = await runner.fork(sourceId, "ca1");

    // The fork is a row, and the row points at a turn it does not hold.
    await expect(store.getSessionById(sessionId)).resolves.toMatchObject({
      title: "Fork: source",
      activeHeadId: "ca1",
      forkedFromSessionId: sourceId,
    });

    const forkTurns = await db
      .select({ turnId: turn_table.turnId })
      .from(turn_table)
      .where(eq(turn_table.sessionId, sessionId));
    expect(forkTurns).toStrictEqual([]);

    // The branch comes back through the pointer, from both readers.
    const branch = await store.getBranchTurns(sessionId);
    expect(branch.map((turn) => turn.id)).toStrictEqual(["cu1", "ca1"]);
    const summaries = await store.listTurnSummaries(sessionId);
    expect(summaries.map((entry) => entry.id)).toStrictEqual(["cu1", "ca1"]);
    const part = branch.at(-1)?.content.content[0]?.content[0];
    expect(part?.type === "text" ? part.text : undefined).toBe("hi there");
  });

  test("enforces pending subagent fork guard from SQLite summary and unblocks after steering notice", async () => {
    const sourceId = "compose-subagent-source";
    await store.saveSession({
      id: sourceId,
      title: "subagent guard",
      metadata: {},
      projectId: null,
    });

    const subagentStartStep: AgentAssistantStep<AgentToolSet> = {
      id: "cs-sub",
      type: "assistant",
      createdAt: 2,
      completedAt: 3,
      status: "done",
      request: unrecordedRequestOf("test-model"),
      content: [
        {
          type: "tool-create-subagent",
          toolCallId: "tc-sub-compose",
          rawInput: "{}",
          state: "output-available",
          input: {
            subagent_type: "research",
            description: "Inspect module",
            prompt: "inspect",
          },
          output: {
            output: "started",
            code: "ok",
            metadata: {
              status: "started",
              name: "AGENT-1",
              sessionId: "sub-compose-1",
            },
          },
        },
      ],
    } as AgentAssistantStep<AgentToolSet>;

    await store.saveTurn(
      {
        id: "ca-sub",
        sessionId: sourceId,
        type: "assistant",
        metadata: {},
        parentId: null,
        createdAt: new Date(2),
        content: assistantTurn("ca-sub", [
          subagentStartStep,
          assistantStep("cs-reply", { text: "waiting on worker" }),
        ]),
      },
      { head: true }
    );

    const runner = createAgentRunner({
      store: store as unknown as AgentRunnerStore,
      resolveHost: () => Promise.reject(new Error("a fork starts no run")),
    });

    await expect(runner.fork(sourceId, "ca-sub")).rejects.toMatchObject({
      code: "FORK_WOULD_CUT_PENDING_WORK",
    });

    // Claim a mid-run subagent completion notice via claimSteeringTurns and settle follow-up turn.
    const notice = await store.insertInboxItem({
      sessionId: sourceId,
      kind: "subagent-settled",
      dedupeKey: "subagent-settled:sub-compose-1",
      deliverAt: "step-boundary",
      content: {
        ...userTurn("cu-notice", "subagent completed"),
        content: [
          {
            id: "cu-notice-step",
            type: "user",
            source: "subagent-settled",
            createdAt: 4,
            status: "done",
            content: [
              { type: "text", text: "subagent completed", createdAt: 4 },
            ],
          },
        ],
      },
      payload: { model: { providerId: "p", modelId: "m" } },
    });
    await store.claimSteeringTurns({
      sessionId: sourceId,
      assistantTurn: {
        ...assistantTurn("ca-sub", [
          subagentStartStep,
          assistantStep("cs-reply", { text: "waiting on worker" }),
        ]),
        status: "streaming",
      } as AgentTurn<AgentToolSet>,
      streamId: "run-compose",
      messageIds: [notice.id],
      settledAt: 5,
    });
    await store.saveTurn(
      {
        id: "ca-after-notice",
        sessionId: sourceId,
        type: "assistant",
        metadata: {},
        parentId: "cu-notice",
        createdAt: new Date(6),
        content: assistantTurn("ca-after-notice", [
          assistantStep("cs-final", { text: "worker report summarized" }),
        ]),
      },
      { head: true }
    );

    const { sessionId } = await runner.fork(sourceId, "ca-after-notice");
    await expect(store.getSessionById(sessionId)).resolves.toMatchObject({
      activeHeadId: "ca-after-notice",
      forkedFromSessionId: sourceId,
    });
  });
});
