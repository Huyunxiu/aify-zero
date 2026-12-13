import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { AgentToolSet } from "@workspace/agent";
import type {
  AgentAssistantStep,
  AgentExtensionStep,
  AgentTurn,
} from "@workspace/agent-client";
import {
  reduceSessionEvents,
  unrecordedRequestOf,
} from "@workspace/agent-client";
import { closeDb, createDb, migrateDb } from "@workspace/db";
import type { Database } from "@workspace/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { JsonlEventLog } from "../../src/storage/event-log/jsonl.js";
import { createSessionLocks } from "../../src/storage/session-lock.js";
import { SQLiteStore } from "../../src/storage/sqlite-store.js";
import { createTestServer } from "../helpers.js";

const BACKENDS = ["sqlite", "jsonl"] as const;
const SESSION = "s-ext-storage";

describe.each(BACKENDS)(
  "extension protocol storage roundtrip (%s)",
  (backend) => {
    let dir: string;
    let db: Database;
    let store: SQLiteStore;

    beforeAll(async () => {
      dir = mkdtempSync(path.join(tmpdir(), "aify-ext-storage-"));
      db = createDb({ url: `file:${path.join(dir, "test.db")}` });
      await migrateDb(db);
      const locks = createSessionLocks();
      store =
        backend === "sqlite"
          ? new SQLiteStore(db)
          : new SQLiteStore(db, {
              locks,
              eventLog: new JsonlEventLog({
                sessionDirOf: (sessionId) =>
                  path.join(dir, "data", "sessions", sessionId),
                locks,
              }),
            });
      await store.saveSession({
        id: SESSION,
        title: "ext-storage",
        metadata: {},
        projectId: null,
      });
    });

    afterAll(() => {
      closeDb(db);
      rmSync(dir, { recursive: true, force: true });
    });

    test("persists and restores turn.extensions, step.extensions, AgentExtensionStep, and approval.outcome", async () => {
      const userTurn: AgentTurn<AgentToolSet> = {
        id: "u-ext",
        type: "user",
        createdAt: 100,
        completedAt: 100,
        status: "done",
        extensions: { "acme.channel": { threadId: "th-9" } },
        content: [
          {
            id: "u-ext-step",
            type: "user",
            createdAt: 100,
            completedAt: 100,
            status: "done",
            source: {
              origin: "user",
              pluginId: "acme.feishu",
              kind: "dm",
              label: "Feishu",
            },
            extensions: { "acme.feishu": { msgId: "om_42" } },
            content: [
              { type: "text", text: "Hello", state: "done", createdAt: 100 },
              {
                type: "extension",
                id: "up-1",
                pluginId: "acme.feishu",
                kind: "quote",
                version: 1,
                state: "done",
                visibility: "visible",
                data: { sender: "Alice" },
                fallback: { title: "Quote", text: "Hello" },
                createdAt: 100,
              },
            ],
          },
        ],
      };

      const stepWithTool: AgentAssistantStep<AgentToolSet> = {
        id: "a-step-1",
        type: "assistant",
        createdAt: 200,
        completedAt: 250,
        status: "done",
        request: unrecordedRequestOf("m"),
        extensions: { "acme.audit": { trace: "t-1" } },
        content: [
          {
            type: "dynamic-tool",
            toolCallId: "tc-1",
            toolName: "guard__destroy",
            pluginId: "mcp:guard",
            state: "approval-responded",
            rawInput: '{"id":"r1"}',
            input: { id: "r1" },
            extensions: { "acme.pr": { pr: 7 } },
            approval: {
              id: "ap-1",
              approved: true,
              createdAt: 210,
              approvedAt: 220,
              outcome: { allowRuleScope: "session" },
              extensions: { "acme.security": { risk: "low" } },
            },
          },
        ],
      };

      const stepWithRequest: AgentExtensionStep = {
        id: "ext-step-req",
        type: "extension",
        pluginId: "builtin.title",
        kind: "session-title",
        createdAt: 260,
        completedAt: 270,
        status: "done",
        request: unrecordedRequestOf("m"),
        content: [
          {
            type: "extension",
            id: "ext-p-1",
            pluginId: "builtin.title",
            kind: "session-title",
            version: 1,
            state: "done",
            visibility: "silent",
            data: { title: "Title" },
            createdAt: 260,
            completedAt: 270,
          },
        ],
      };

      const stepWithoutRequest: AgentExtensionStep = {
        id: "ext-step-noreq",
        type: "extension",
        pluginId: "acme.sync",
        kind: "summary",
        createdAt: 280,
        completedAt: 290,
        status: "done",
        content: [
          {
            type: "extension",
            id: "ext-p-2",
            pluginId: "acme.sync",
            kind: "summary-card",
            version: 1,
            state: "done",
            visibility: "visible",
            data: { synced: 3 },
            fallback: { title: "Synced", text: "3 items" },
            createdAt: 280,
            completedAt: 290,
          },
        ],
      };

      const assistantTurn: AgentTurn<AgentToolSet> = {
        id: "a-ext",
        type: "assistant",
        createdAt: 200,
        completedAt: 290,
        status: "done",
        extensions: { "acme.turn": { costTier: "standard" } },
        content: [stepWithTool, stepWithRequest, stepWithoutRequest],
      };

      await store.saveTurn(
        {
          id: "u-ext",
          sessionId: SESSION,
          type: "user",
          metadata: {},
          parentId: null,
          createdAt: new Date(100),
          content: userTurn,
        },
        { head: true }
      );
      await store.saveTurn(
        {
          id: "a-ext",
          sessionId: SESSION,
          type: "assistant",
          metadata: {},
          parentId: "u-ext",
          createdAt: new Date(200),
          content: assistantTurn,
        },
        { head: true }
      );

      const branch = await store.getBranchTurns(SESSION);
      const events = await store.listSessionEvents({ sessionId: SESSION });
      const rebuilt = reduceSessionEvents<AgentToolSet>(events);
      const page = await store.listTranscriptPage({ sessionId: SESSION });
      const stepsPage = await store.listTurnSteps({
        sessionId: SESSION,
        turnId: "a-ext",
      });

      expect(branch[0]?.content.extensions).toStrictEqual(userTurn.extensions);
      expect(branch[1]?.content.extensions).toStrictEqual(
        assistantTurn.extensions
      );
      expect(rebuilt.map((entry) => entry.content)).toStrictEqual(
        branch.map((entry) => entry.content)
      );
      expect(page.items[1]?.detail.extensions).toStrictEqual({
        "acme.turn": { costTier: "standard" },
      });
      expect(stepsPage.steps.map((entry) => entry.step)).toStrictEqual([
        stepWithTool,
        stepWithRequest,
        stepWithoutRequest,
      ]);
    });
  }
);

describe("extension protocol across oRPC query endpoints", () => {
  test("serves extension turns, steps, and approval.outcome over oRPC listTranscriptPage and listTurnSteps", async () => {
    const server = await createTestServer("aify-ext-orpc-");
    try {
      const sessionId = "s-orpc-ext";
      await server.runtime.store.saveSession({
        id: sessionId,
        title: "ext-orpc",
        metadata: {},
        projectId: null,
      });
      const turn: AgentTurn<AgentToolSet> = {
        id: "a-wire",
        type: "assistant",
        createdAt: 100,
        completedAt: 200,
        status: "done",
        extensions: { "acme.wire": { version: 1 } },
        content: [
          {
            id: "ext-wire-step",
            type: "extension",
            pluginId: "acme.wire",
            kind: "card",
            createdAt: 150,
            completedAt: 180,
            status: "done",
            content: [
              {
                type: "extension",
                id: "ext-wire-part",
                pluginId: "acme.wire",
                kind: "card",
                version: 1,
                state: "done",
                visibility: "visible",
                data: { ok: true },
                fallback: { title: "Wire", text: "OK" },
                createdAt: 150,
                completedAt: 180,
              },
            ],
          },
          {
            id: "a-wire-step",
            type: "assistant",
            createdAt: 185,
            completedAt: 195,
            status: "done",
            request: unrecordedRequestOf("m"),
            content: [
              {
                type: "dynamic-tool",
                toolCallId: "tc-wire",
                toolName: "guard__destroy",
                pluginId: "mcp:guard",
                state: "approval-responded",
                rawInput: '{"id":"r1"}',
                input: { id: "r1" },
                approval: {
                  id: "ap-wire",
                  approved: true,
                  createdAt: 186,
                  approvedAt: 190,
                  outcome: { allowRuleScope: "session", decidedBy: "operator" },
                  extensions: { "acme.policy": { risk: "low" } },
                },
              },
            ],
          },
        ],
      };

      await server.runtime.store.saveTurn(
        {
          id: "a-wire",
          sessionId,
          type: "assistant",
          metadata: {},
          parentId: null,
          createdAt: new Date(100),
          content: turn,
        },
        { head: true }
      );

      const transcriptPage = await server.client.session.listSessionTranscript({
        sessionId,
      });
      const stepPage = await server.client.session.listTurnSteps({
        sessionId,
        turnId: "a-wire",
      });

      expect(transcriptPage.items[0]?.detail.extensions).toStrictEqual({
        "acme.wire": { version: 1 },
      });
      expect(stepPage.steps[0]?.step).toMatchObject({
        type: "extension",
        pluginId: "acme.wire",
        kind: "card",
      });
      expect(stepPage.steps[1]?.step).toMatchObject({
        type: "assistant",
        content: [
          {
            type: "dynamic-tool",
            pluginId: "mcp:guard",
            approval: {
              id: "ap-wire",
              outcome: { allowRuleScope: "session", decidedBy: "operator" },
              extensions: { "acme.policy": { risk: "low" } },
            },
          },
        ],
      });
    } finally {
      await server.close();
    }
  });
});
