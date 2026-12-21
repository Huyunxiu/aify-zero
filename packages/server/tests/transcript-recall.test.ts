import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { AgentToolSet, AgentTurn } from "@workspace/agent-client";
import {
  TRANSCRIPT_SEARCH_TOTAL_CAP,
  TRANSCRIPT_TURN_MAX_CHARS,
} from "@workspace/agent-client";
import {
  closeDb,
  createDb,
  migrateDb,
  session_event_table,
} from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import type { MemoryLifecycleEvent } from "../src/memory/adapter";
import { SQLiteStore } from "../src/storage/sqlite-store";

let directory: string;
let store: SQLiteStore;
let db: ReturnType<typeof createDb>;
let close: () => void;
let memoryLifecycleEvent:
  | ((event: MemoryLifecycleEvent) => Promise<void> | void)
  | undefined;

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
    db = createDb({ url: `file:${path.join(directory, "test.db")}` });
    await migrateDb(db);
    memoryLifecycleEvent = undefined;
    store = new SQLiteStore(db, {
      onMemoryLifecycleEvent: (event) => memoryLifecycleEvent?.(event),
    });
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
      // The snippet is what the model reads from a hit: external content must
      // give the words back with the match marked.
      const englishSnippet = english.hits[0]?.snippet ?? "";
      expect({
        memory: englishSnippet.includes("[memory]"),
        index: englishSnippet.includes("[index]"),
        chinese: chinese.hits[0]?.snippet.includes("[记忆系统]"),
      }).toStrictEqual({ memory: true, index: true, chinese: true });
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

    test("treats LIKE and MATCH metacharacters as text", async () => {
      await store.saveSession({ id: "s1", title: "Special", botId: "bot-a" });
      await saveTurn("s1", userTurn("t1", "the rate is 100% now"));
      await saveTurn("s1", userTurn("t2", "an under_score name"));
      await saveTurn("s1", userTurn("t3", "a quoted word"));

      const percent = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "%",
        limit: 10,
      });
      const underscore = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "_",
        limit: 10,
      });
      const quoted = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: 'a"b',
        limit: 10,
      });
      const operator = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "memory AND",
        limit: 10,
      });

      expect(percent.total).toBe(1);
      expect(underscore.total).toBe(1);
      expect(quoted.total).toBe(0);
      expect(operator.total).toBe(0);
    });

    test("indexes one turn once when it settles twice", async () => {
      await store.saveSession({ id: "s1", title: "Twice", botId: "bot-a" });
      const turn = userTurn("t1", "only one memory row");
      await saveTurn("s1", turn);
      await saveTurn("s1", turn);

      const page = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "only one",
        limit: 10,
      });

      expect(page.total).toBe(1);
    });

    test("cuts one turn excerpt to the read budget", async () => {
      await store.saveSession({ id: "s1", title: "Long", botId: "bot-a" });
      await saveTurn("s1", userTurn("t1", "x".repeat(2500)));

      const page = await store.transcripts.read({
        botId: "bot-a",
        currentSessionId: "current",
        sessionId: "s1",
        offset: 0,
        limit: 1,
      });

      expect(page?.turns[0]?.text).toHaveLength(TRANSCRIPT_TURN_MAX_CHARS);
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

    test("TranscriptIndex.read returns a bounded page and excludes the asking session", async () => {
      await store.saveSession({ id: "s1", title: "Page", botId: "bot-a" });
      await saveTurn("s1", userTurn("t1", "first memory turn"));
      await saveTurn("s1", assistantTurn("t2", "second memory turn"));

      const page = await store.transcripts.read({
        botId: "bot-a",
        currentSessionId: "current",
        sessionId: "s1",
        offset: 0,
        limit: 1,
      });
      expect(page?.turns).toHaveLength(1);
      expect(page?.total).toBe(2);

      const selfPage = await store.transcripts.read({
        botId: "bot-a",
        currentSessionId: "current",
        sessionId: "current",
        offset: 0,
        limit: 1,
      });
      expect(selfPage).toBeNull();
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

      const second = await store.backfillTranscriptIndex();
      const forced = await store.backfillTranscriptIndex({ force: true });

      expect(indexed).toBe(1);
      expect(second).toBe(0);
      expect(forced).toBe(1);
      expect(page.hits).toHaveLength(1);
    });

    test("a forced rebuild clears rows when the log holds no turn", async () => {
      await store.saveSession({ id: "s1", title: "Old talk", botId: "bot-a" });
      await saveTurn("s1", userTurn("t1", "a turn the log loses"));
      await store.backfillTranscriptIndex();
      // A half-finished pass, or a pruned log, leaves rows with no turn to
      // rebuild them from.
      await db
        .delete(session_event_table)
        .where(eq(session_event_table.sessionId, "s1"));

      const skipped = await store.backfillTranscriptIndex();
      const rowsAfterSkip = await store.transcripts.hasSessionRows("s1");
      const forced = await store.backfillTranscriptIndex({ force: true });
      const rowsAfterForce = await store.transcripts.hasSessionRows("s1");

      expect({ skipped, rowsAfterSkip, forced, rowsAfterForce }).toStrictEqual({
        skipped: 0,
        rowsAfterSkip: true,
        forced: 0,
        rowsAfterForce: false,
      });
    });

    test("indexes only a bounded excerpt of a very long turn", async () => {
      await store.saveSession({ id: "s1", title: "Long talk", botId: "bot-a" });
      await saveTurn(
        "s1",
        userTurn(
          "t1",
          `HEADWORD ${"x".repeat(9000)} MIDDLEWORD ${"y".repeat(5000)} TAILWORD`
        )
      );
      await store.backfillTranscriptIndex();
      const find = async (query: string) =>
        await store.transcripts.search({
          botId: "bot-a",
          currentSessionId: "current",
          query,
          limit: 10,
        });

      // The head keeps the topic, the tail keeps the latest context, and the
      // middle falls out; the Session Event Log still holds every word.
      const head = await find("HEADWORD");
      const middle = await find("MIDDLEWORD");
      const tail = await find("TAILWORD");
      expect({
        head: head.total,
        middle: middle.total,
        tail: tail.total,
      }).toStrictEqual({
        head: 1,
        middle: 0,
        tail: 1,
      });

      const page = await store.transcripts.read({
        botId: "bot-a",
        currentSessionId: "current",
        sessionId: "s1",
        offset: 0,
        limit: 5,
      });
      expect(page?.turns[0]?.text.length).toBeLessThanOrEqual(
        TRANSCRIPT_TURN_MAX_CHARS
      );
    });

    test("a rebuilt index does not repeat a turn", async () => {
      await store.saveSession({ id: "s1", title: "Old talk", botId: "bot-a" });
      await saveTurn("s1", userTurn("t1", "alpha beta memory note"));

      await store.backfillTranscriptIndex();
      await store.backfillTranscriptIndex({ force: true });
      const found = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "alpha beta",
        limit: 10,
      });

      expect(found.total).toBe(1);
      expect(found.hits).toHaveLength(1);
    });

    test("caps the reported total", async () => {
      await store.saveSession({ id: "s1", title: "Many", botId: "bot-a" });
      for (let index = 0; index < TRANSCRIPT_SEARCH_TOTAL_CAP + 5; index += 1) {
        await saveTurn("s1", userTurn(`t-${index}`, "capstone memory note"));
      }
      await store.backfillTranscriptIndex();

      const found = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "capstone",
        limit: 10,
      });

      expect({ hits: found.hits.length, total: found.total }).toStrictEqual({
        hits: 10,
        total: TRANSCRIPT_SEARCH_TOTAL_CAP,
      });
    });

    test("drops a session's rows when the session is deleted", async () => {
      await store.saveSession({ id: "s1", title: "Doomed", botId: "bot-a" });
      await saveTurn("s1", userTurn("t1", "deleted memory note"));
      await store.backfillTranscriptIndex();
      await expect(
        store.transcripts.hasSessionRows("s1")
      ).resolves.toBeTruthy();

      await store.deleteSession("s1", new Date());

      const found = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "deleted memory",
        limit: 10,
      });
      // The words must leave the virtual table too: a row-only delete would
      // keep the entry findable by MATCH and grow the index forever.
      const stale = await db.$client.execute({
        sql: "select rowid from transcript_fts where transcript_fts match ?",
        args: ['"deleted"'],
      });
      expect({
        rows: await store.transcripts.hasSessionRows("s1"),
        hits: found.total,
        stale: stale.rows.length,
      }).toStrictEqual({ rows: false, hits: 0, stale: 0 });
    });

    test("indexes concise tool-action skeletons while keeping huge raw outputs out", async () => {
      await store.saveSession({
        id: "s-tools",
        title: "Tool session",
        botId: "bot-a",
      });
      const giantLog = "noise ".repeat(500);
      const toolTurn = {
        id: "t-tool",
        type: "assistant",
        createdAt: Date.now(),
        completedAt: Date.now(),
        status: "done",
        content: [
          {
            id: "step-1",
            type: "assistant",
            createdAt: Date.now(),
            status: "done",
            content: [
              { type: "text", text: "Fixed the migration.", state: "done" },
              {
                type: "tool-call",
                toolCallId: "c1",
                toolName: "edit-file",
                input: { path: "packages/db/src/schema/index.ts" },
              },
              {
                type: "tool-result",
                toolCallId: "c1",
                toolName: "edit-file",
                output: { type: "text", value: giantLog },
              },
            ],
          },
        ],
      } as unknown as AgentTurn<AgentToolSet>;

      await saveTurn("s-tools", toolTurn);

      const byToolPath = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "edit-file schema/index.ts",
        limit: 10,
      });
      const byNoise = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "noise",
        limit: 10,
      });

      expect(byToolPath.hits).toHaveLength(1);
      expect(byNoise.hits).toHaveLength(0);
    });

    test("supports cross-Bot recall within a shared Project", async () => {
      await store.saveSession({
        id: "s-bot-a",
        title: "Bot A work",
        botId: "bot-a",
        projectId: "proj-shared",
      });
      await saveTurn("s-bot-a", userTurn("t1", "shared drizzle decision"));

      const hits = await store.transcripts.search({
        botId: "bot-b",
        scope: "project",
        projectId: "proj-shared",
        currentSessionId: "current",
        query: "drizzle decision",
        limit: 10,
      });
      const readPage = await store.transcripts.read({
        botId: "bot-b",
        projectId: "proj-shared",
        currentSessionId: "current",
        sessionId: "s-bot-a",
        offset: 0,
        limit: 5,
      });

      expect(hits.hits.map((hit) => hit.sessionId)).toStrictEqual(["s-bot-a"]);
      expect(readPage?.turns).toHaveLength(1);
    });

    test("indexes steering-split turns via claimSteeringTurns and promoted Side Sessions", async () => {
      await store.saveSession({
        id: "s-steer",
        title: "Steered",
        botId: "bot-a",
      });
      const runningAssistant = assistantTurn("a-running", "halfway reply");
      await store.saveTurn({
        id: "a-running",
        sessionId: "s-steer",
        type: "assistant",
        parentId: null,
        createdAt: new Date(1000),
        content: { ...runningAssistant, status: "streaming" },
        runId: "run-1",
      });

      await store.insertInboxItem({
        sessionId: "s-steer",
        kind: "user-message",
        dedupeKey: "steer-1",
        deliverAt: "step-boundary",
        content: userTurn("u-steer", "steering priority message") as never,
        payload: {
          model: { providerId: "p", modelId: "m" },
        },
      });
      const inbox = await store.listInboxItems("s-steer");
      await store.claimSteeringTurns({
        sessionId: "s-steer",
        assistantTurn: runningAssistant,
        streamId: "run-1",
        messageIds: inbox.map((item) => item.id),
        settledAt: 2000,
      });

      const foundSteer = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "steering priority",
        limit: 10,
      });
      expect(foundSteer.hits.map((h) => h.sessionId)).toStrictEqual([
        "s-steer",
      ]);

      // Promote a Side Session with an own settled turn and verify recall + event.
      const promotedEvents: number[] = [];
      memoryLifecycleEvent = (event) => {
        if (event.type === "session.promoted") {
          promotedEvents.push(event.forkTurnSeq);
        }
      };

      await store.saveSession({
        id: "s-side",
        title: "Side",
        botId: "bot-a",
        kind: "side",
        parentSessionId: "s-steer",
        forkedFromSessionId: "s-steer",
        activeHeadId: "u-steer",
      });
      await saveTurn("s-side", userTurn("u-side-1", "promoted side finding"));
      await store.promoteSession("s-side");

      const foundSide = await store.transcripts.search({
        botId: "bot-a",
        currentSessionId: "current",
        query: "promoted side finding",
        limit: 10,
      });
      expect(foundSide.hits.map((h) => h.sessionId)).toStrictEqual(["s-side"]);
      expect(promotedEvents).toStrictEqual([2]);
    });
  });
});
