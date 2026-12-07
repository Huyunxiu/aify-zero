import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { AgentToolSet, AgentTurn } from "@workspace/agent-client";
import { closeDb, createDb, migrateDb } from "@workspace/db";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createBotMemoryPorts } from "../src/memory/ports";
import { SQLiteStore } from "../src/storage/sqlite-store";

let directory: string;
let store: SQLiteStore;
let close: () => void;

const userTurn = (id: string, text: string): AgentTurn<AgentToolSet> =>
  ({
    id,
    type: "user",
    createdAt: Date.now(),
    status: "done",
    content: [
      {
        id: `${id}-step`,
        type: "user",
        createdAt: Date.now(),
        status: "done",
        content: [{ type: "text", text, createdAt: Date.now() }],
      },
    ],
  }) as unknown as AgentTurn<AgentToolSet>;

const assistantTurn = (id: string, text: string): AgentTurn<AgentToolSet> =>
  ({
    id,
    type: "assistant",
    createdAt: Date.now(),
    status: "done",
    content: [
      {
        id: `${id}-step`,
        type: "assistant",
        createdAt: Date.now(),
        status: "done",
        content: [{ type: "text", text, state: "done", createdAt: Date.now() }],
      },
    ],
  }) as unknown as AgentTurn<AgentToolSet>;

const saveTurn = async (
  sessionId: string,
  turn: AgentTurn<AgentToolSet>
): Promise<void> => {
  await store.saveTurn({
    id: turn.id,
    sessionId,
    type: turn.type,
    parentId: null,
    createdAt: new Date(turn.createdAt),
    content: turn,
    runId: null,
  });
};

describe("transcript recall", () => {
  beforeEach(async () => {
    directory = mkdtempSync(path.join(tmpdir(), "aify-recall-"));
    const db = createDb({ url: `file:${path.join(directory, "test.db")}` });
    await migrateDb(db);
    store = new SQLiteStore(db);
    close = () => {
      closeDb(db);
    };
  });

  afterEach(() => {
    close();
    rmSync(directory, { force: true, recursive: true });
  });

  describe("the transcript recall index", () => {
    test("finds English and Chinese text in settled turns", async () => {
      await store.saveSession({
        id: "s1",
        title: "Memory talk",
        botId: "bot-a",
      });
      await saveTurn(
        "s1",
        userTurn("t1", "We agreed that the memory index stays short.")
      );
      await saveTurn("s1", assistantTurn("t2", "这是记忆系统的说明。"));

      const english = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "memory index",
        limit: 10,
      });
      const chinese = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "记忆系统",
        limit: 10,
      });

      expect(english.hits).toHaveLength(1);
      expect(english.hits[0]?.sessionId).toBe("s1");
      expect(chinese.hits).toHaveLength(1);
      expect(chinese.hits[0]?.title).toBe("Memory talk");
    });

    test("keeps each Bot, kind, and live session apart", async () => {
      await store.saveSession({ id: "s1", title: "Mine", botId: "bot-a" });
      await saveTurn("s1", userTurn("t1", "shared memory topic"));
      await store.saveSession({ id: "other", title: "Other", botId: "bot-b" });
      await saveTurn("other", userTurn("t2", "shared memory topic"));
      await store.saveSession({
        id: "child",
        title: "Child",
        botId: "bot-a",
        kind: "subagent",
      });
      await saveTurn("child", userTurn("t3", "shared memory topic"));
      await store.saveSession({ id: "gone", title: "Gone", botId: "bot-a" });
      await saveTurn("gone", userTurn("t4", "shared memory topic"));
      await store.deleteSession("gone", new Date());

      const page = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "s1",
        query: "shared memory",
        limit: 10,
      });

      expect(page.hits.map((hit) => hit.sessionId)).toStrictEqual([]);
    });

    test("returns one hit when a fork copies an ancestor turn", async () => {
      await store.saveSession({ id: "s1", title: "Original", botId: "bot-a" });
      await saveTurn("s1", userTurn("t1", "a repeated ancestor turn"));
      await store.saveSession({
        id: "fork",
        title: "Fork",
        botId: "bot-a",
        forkedFromSessionId: "s1",
      });
      await saveTurn("fork", userTurn("t1", "a repeated ancestor turn"));

      const page = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "repeated ancestor",
        limit: 10,
      });

      expect(page.total).toBe(1);
      expect(page.hits).toHaveLength(1);
    });

    test("applies a project and a date filter", async () => {
      await store.saveSession({
        id: "s1",
        title: "Project talk",
        botId: "bot-a",
        projectId: "project-1",
      });
      await saveTurn("s1", userTurn("t1", "project memory detail"));
      await store.saveSession({
        id: "s2",
        title: "No project",
        botId: "bot-a",
      });
      await saveTurn("s2", userTurn("t2", "project memory detail"));

      const page = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "project memory",
        projectId: "project-1",
        limit: 10,
      });

      expect(page.hits.map((hit) => hit.sessionId)).toStrictEqual(["s1"]);
    });

    test("narrows a search by date", async () => {
      await store.saveSession({ id: "s1", title: "Dated", botId: "bot-a" });
      await saveTurn("s1", userTurn("t1", "dated memory detail"));

      const future = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "dated memory",
        from: Date.now() + 86_400_000,
        limit: 10,
      });
      const today = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "dated memory",
        from: Date.now() - 86_400_000,
        limit: 10,
      });

      expect(future.hits).toHaveLength(0);
      expect(today.hits).toHaveLength(1);
    });

    test("falls back to a substring scan for a short word", async () => {
      await store.saveSession({ id: "s1", title: "Short", botId: "bot-a" });
      await saveTurn("s1", userTurn("t1", "我们讨论过记忆这个主题。"));

      const page = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "记忆",
        limit: 10,
      });

      expect(page.hits).toHaveLength(1);
    });

    test("the read port returns a bounded page and refuses the asking session", async () => {
      await store.saveSession({ id: "s1", title: "Page", botId: "bot-a" });
      await saveTurn("s1", userTurn("t1", "first memory turn"));
      await saveTurn("s1", assistantTurn("t2", "second memory turn"));

      const ports = createBotMemoryPorts({
        paths: { getBotMemoryDir: () => path.join(directory, "memory") },
        transcripts: store.transcripts,
        botId: "bot-a",
        sessionId: "current",
      });

      const page = await ports.recall.read({ sessionId: "s1", limit: 1 });
      expect(page.turns).toHaveLength(1);
      expect(page.total).toBe(2);
      expect(page.nextOffset).toBe(1);

      await expect(
        ports.recall.read({ sessionId: "current", limit: 1 })
      ).rejects.toThrow(/not a settled main session/);
    });

    test("backfills sessions that were never indexed", async () => {
      await store.saveSession({ id: "s1", title: "Old talk", botId: "bot-a" });
      await saveTurn("s1", userTurn("t1", "pre feature memory note"));
      await store.transcripts.removeSession("s1");

      const indexed = await store.backfillTranscriptIndex();
      const page = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "pre feature",
        limit: 10,
      });

      expect(indexed).toBe(1);
      expect(page.hits).toHaveLength(1);
    });
  });
});
