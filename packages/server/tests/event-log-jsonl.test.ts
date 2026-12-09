/**
 * The JSONL Session Event Log through the runtime seam.
 *
 * Every case enters through `createServerRuntime` and its store, and it asserts
 * on observable effects: the file that holds the facts, the bytes on disk, and
 * the records a reader gets back. A second runtime against the same database
 * and data directory is how a restart is proved.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";

import type { AgentToolSet } from "@workspace/agent";
import type { AgentTurn } from "@workspace/agent-client";
import {
  closeDb,
  createDb,
  migrateDb,
  session_event_table,
  session_table,
  transcript_turn_table,
  turn_table,
} from "@workspace/db";
import type { Database } from "@workspace/db";
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";

import { createServerRuntime } from "../src/runtime";
import type { ServerRuntime } from "../src/runtime";
import {
  assistantStep,
  assistantTurn,
  userTurn,
} from "./helpers/compaction-fixtures";

const DAY_MS = 24 * 60 * 60 * 1000;
const COLD_SUFFIX = "events.jsonl.zst";
const HOT_SUFFIX = "events.jsonl";

const hotPathOf = (dataDir: string, sessionId: string): string =>
  path.join(dataDir, "sessions", sessionId, HOT_SUFFIX);
const coldPathOf = (dataDir: string, sessionId: string): string =>
  path.join(dataDir, "sessions", sessionId, COLD_SUFFIX);

type Harness = {
  dir: string;
  dataDir: string;
  db: Database;
  runtime: ServerRuntime;
};

type RuntimeOptions = {
  eventStore?: "jsonl" | "sqlite";
  compressIdleDays?: number;
  env?: NodeJS.ProcessEnv;
};

/** Create one runtime on a fresh database and data directory. */
async function openHarness(
  prefix: string,
  options: RuntimeOptions = {}
): Promise<Harness> {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  const dataDir = path.join(dir, "data");
  const db = createDb({ url: `file:${path.join(dir, "test.db")}` });
  await migrateDb(db);
  const runtime = createServerRuntime({
    db,
    dataDir,
    ...(options.eventStore === undefined
      ? {}
      : { eventStore: options.eventStore }),
    ...(options.compressIdleDays === undefined
      ? {}
      : { compressIdleDays: options.compressIdleDays }),
    ...(options.env === undefined ? {} : { env: options.env }),
  });
  await runtime.start();

  return { dir, dataDir, db, runtime };
}

/** Stop one runtime and remove everything it wrote. */
async function closeHarness(harness: Harness): Promise<void> {
  await harness.runtime.stop();
  closeDb(harness.db);
  rmSync(harness.dir, { recursive: true, force: true });
}

/** Run one case against a fresh runtime, then tear it down. */
async function withHarness(
  prefix: string,
  run: (harness: Harness) => Promise<void>,
  options: RuntimeOptions = {}
): Promise<void> {
  const harness = await openHarness(prefix, options);
  try {
    await run(harness);
  } finally {
    await closeHarness(harness);
  }
}

/** One session row that a store write can use. */
async function saveSession(
  runtime: ServerRuntime,
  sessionId: string,
  extra: { forkedFromSessionId?: string; activeHeadId?: string } = {}
): Promise<void> {
  await runtime.store.saveSession({
    id: sessionId,
    title: sessionId,
    metadata: {},
    projectId: null,
    kind: "main",
    ...extra,
  });
}

/** One user turn, written as a run writes it. */
async function writeUserTurn(
  runtime: ServerRuntime,
  sessionId: string,
  turnId: string,
  text: string
): Promise<void> {
  await runtime.store.saveTurn(
    {
      id: turnId,
      sessionId,
      type: "user",
      metadata: {},
      parentId: null,
      runId: "run-1",
      createdAt: new Date(1),
      content: userTurn(turnId, text),
    },
    { head: true }
  );
}

/** One settled assistant turn with a text answer. */
async function writeAnswerTurn(
  runtime: ServerRuntime,
  sessionId: string,
  turnId: string,
  parentId: string,
  text: string
): Promise<void> {
  const step = assistantStep(`${turnId}-step`, { text });
  const content = {
    ...assistantTurn(turnId, [step]),
    status: "done",
    completedAt: 2,
  } as AgentTurn<AgentToolSet>;

  await runtime.store.saveTurn(
    {
      id: turnId,
      sessionId,
      type: "assistant",
      metadata: {},
      parentId,
      runId: "run-1",
      createdAt: new Date(2),
      content,
    },
    { head: true }
  );
}

/** Append facts until the hot log passes the cold size floor. */
async function fillHotLog(
  runtime: ServerRuntime,
  sessionId: string,
  count = 120
): Promise<void> {
  const text = "x".repeat(700);
  for (let index = 0; index < count; index += 1) {
    await runtime.store.appendSessionEvent({
      sessionId,
      event: { type: "action", at: index, payload: { kind: "fill", text } },
    });
  }
}

describe("the JSONL session event log", () => {
  test("stores a new session as JSONL by default", async () => {
    await withHarness(
      "aify-event-jsonl-default-",
      async ({ dataDir, runtime }) => {
        const sessionId = "session-default";
        await saveSession(runtime, sessionId);
        await writeUserTurn(runtime, sessionId, "u1", "hello");

        expect(existsSync(hotPathOf(dataDir, sessionId))).toBeTruthy();

        // The table keeps no row of this session's facts.
        const rows = await runtime.db
          .select({ seq: session_event_table.seq })
          .from(session_event_table)
          .where(eq(session_event_table.sessionId, sessionId));
        expect(rows).toStrictEqual([]);
      }
    );
  });

  test("writes a compact line and reads it back with its session id", async () => {
    await withHarness(
      "aify-event-jsonl-lines-",
      async ({ dataDir, runtime }) => {
        const sessionId = "session-lines";
        await saveSession(runtime, sessionId);
        await writeUserTurn(runtime, sessionId, "u1", "hello");

        const firstLine = readFileSync(hotPathOf(dataDir, sessionId), "utf-8")
          .split("\n")
          .find((line) => line.length > 0);
        const first = JSON.parse(firstLine ?? "{}") as Record<string, unknown>;

        expect(Object.keys(first)).toStrictEqual([
          "seq",
          "type",
          "v",
          "at",
          "turnId",
          "runId",
          "payload",
        ]);
        // A null key is absent, not stored as null.
        expect("stepId" in first).toBeFalsy();

        const events = await runtime.store.listSessionEvents({ sessionId });
        expect(events[0]?.id).toBe(1);
        expect(events[0]?.sessionId).toBe(sessionId);
      }
    );
  });

  test("selects the table backend by its environment name", async () => {
    await withHarness(
      "aify-event-sqlite-",
      async ({ dataDir, runtime }) => {
        const sessionId = "session-sqlite";
        await saveSession(runtime, sessionId);
        await writeUserTurn(runtime, sessionId, "u1", "hello");

        expect(existsSync(hotPathOf(dataDir, sessionId))).toBeFalsy();

        const rows = await runtime.db
          .select({ seq: session_event_table.seq })
          .from(session_event_table)
          .where(eq(session_event_table.sessionId, sessionId));
        expect(rows.length).toBeGreaterThan(0);
      },
      { env: { AIFY_EVENT_STORE: "sqlite" } }
    );
  });

  test("rejects an unknown backend and an invalid idle window at startup", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "aify-event-invalid-"));
    const db = createDb({ url: `file:${path.join(dir, "test.db")}` });
    await migrateDb(db);

    try {
      expect(() =>
        createServerRuntime({
          db,
          dataDir: path.join(dir, "data"),
          env: { AIFY_EVENT_STORE: "jsonlines" },
        })
      ).toThrow(/AIFY_EVENT_STORE/u);

      expect(() =>
        createServerRuntime({
          db,
          dataDir: path.join(dir, "data"),
          env: { AIFY_EVENT_COMPRESS_IDLE_DAYS: "soon" },
        })
      ).toThrow(/AIFY_EVENT_COMPRESS_IDLE_DAYS/u);

      expect(() =>
        createServerRuntime({
          db,
          dataDir: path.join(dir, "data"),
          env: { AIFY_EVENT_COMPRESS_IDLE_DAYS: "-1" },
        })
      ).toThrow(/AIFY_EVENT_COMPRESS_IDLE_DAYS/u);
    } finally {
      closeDb(db);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("compresses an idle hot log to zstd and keeps its history readable", async () => {
    await withHarness("aify-event-seal-", async ({ dataDir, runtime }) => {
      const sessionId = "session-seal";
      await saveSession(runtime, sessionId);
      await fillHotLog(runtime, sessionId);

      const hot = hotPathOf(dataDir, sessionId);
      const cold = coldPathOf(dataDir, sessionId);
      expect(statSync(hot).size).toBeGreaterThan(64 * 1024);

      // The log is hot now, so the pass leaves it alone.
      const sealedWhileHot = await runtime.store.compressIdleEventLogs({
        now: Date.now(),
      });
      const sealedWhenIdle = await runtime.store.compressIdleEventLogs({
        now: Date.now() + 8 * DAY_MS,
      });
      const firstPage = await runtime.store.listSessionEvents({
        sessionId,
        limit: 500,
      });
      const firstPayload = firstPage[0]?.payload as
        | { text?: string }
        | undefined;

      expect({
        sealedWhileHot,
        sealedWhenIdle,
        hotAfter: existsSync(hot),
        coldAfter: existsSync(cold),
        events: firstPage.length,
        firstText: firstPayload?.text?.length,
      }).toStrictEqual({
        sealedWhileHot: 0,
        sealedWhenIdle: 1,
        hotAfter: false,
        coldAfter: true,
        events: 120,
        firstText: 700,
      });

      // A read never inflates cold storage.
      expect(existsSync(cold)).toBeTruthy();
      expect(existsSync(hot)).toBeFalsy();
    });
  });

  test("leaves a running session, a small log, and a recent log hot", async () => {
    await withHarness("aify-event-eligible-", async ({ dataDir, runtime }) => {
      const future = Date.now() + 8 * DAY_MS;

      const running = "session-running";
      await saveSession(runtime, running);
      await fillHotLog(runtime, running);
      await runtime.store.setActiveStream(running, "stream-1", {
        recordActivity: false,
      });

      const small = "session-small";
      await saveSession(runtime, small);
      await writeUserTurn(runtime, small, "u1", "short");

      const recent = "session-recent";
      await saveSession(runtime, recent);
      await fillHotLog(runtime, recent);

      // Only `recent` is idle and big when the clock is now.
      const sealedNow = await runtime.store.compressIdleEventLogs({
        now: Date.now(),
      });
      const sealedLater = await runtime.store.compressIdleEventLogs({
        now: future,
      });

      expect({
        sealedNow,
        sealedLater,
        runningHot: existsSync(hotPathOf(dataDir, running)),
        smallHot: existsSync(hotPathOf(dataDir, small)),
        recentCold: existsSync(coldPathOf(dataDir, recent)),
      }).toStrictEqual({
        sealedNow: 0,
        sealedLater: 1,
        runningHot: true,
        smallHot: true,
        recentCold: true,
      });
    });
  });

  test("disables cold compression when the idle window is zero", async () => {
    await withHarness(
      "aify-event-disabled-",
      async ({ dataDir, runtime }) => {
        const sessionId = "session-disabled";
        await saveSession(runtime, sessionId);
        await fillHotLog(runtime, sessionId);

        await expect(
          runtime.store.compressIdleEventLogs({
            now: Date.now() + 30 * DAY_MS,
          })
        ).resolves.toBe(0);
        expect(existsSync(hotPathOf(dataDir, sessionId))).toBeTruthy();
      },
      { compressIdleDays: 0 }
    );
  });

  test("compresses a soft-deleted session that is idle", async () => {
    await withHarness("aify-event-deleted-", async ({ dataDir, runtime }) => {
      const sessionId = "session-deleted";
      await saveSession(runtime, sessionId);
      await fillHotLog(runtime, sessionId);
      await runtime.store.deleteSession(sessionId, new Date());

      await expect(
        runtime.store.compressIdleEventLogs({ now: Date.now() + 8 * DAY_MS })
      ).resolves.toBe(1);
      expect(existsSync(coldPathOf(dataDir, sessionId))).toBeTruthy();
    });
  });

  test("keeps a cold log cold while a transcript, a step page, a fork, and recall read it", async () => {
    await withHarness(
      "aify-event-cold-reads-",
      async ({ dataDir, db, runtime }) => {
        const sessionId = "session-cold";
        await saveSession(runtime, sessionId);
        await writeUserTurn(runtime, sessionId, "u1", "what is the plan?");
        await writeAnswerTurn(runtime, sessionId, "a1", "u1", "the plan");
        // Cold compression has a size floor, so the log must be a real one.
        await fillHotLog(runtime, sessionId);

        const cold = coldPathOf(dataDir, sessionId);
        await expect(
          runtime.store.compressIdleEventLogs({ now: Date.now() + 8 * DAY_MS })
        ).resolves.toBe(1);
        expect(existsSync(cold)).toBeTruthy();

        await runtime.store.getBranchTurns(sessionId);
        await runtime.store.listTurnSteps({ sessionId, turnId: "a1" });
        await runtime.store.listTurnSummaries(sessionId);

        // A fork reads the inherited turn from the cold source.
        await saveSession(runtime, "session-fork", {
          forkedFromSessionId: sessionId,
          activeHeadId: "a1",
        });
        const forked = await runtime.store.getBranchTurns("session-fork");

        await runtime.store.backfillTranscriptIndex({ force: true });
        const indexed = await db
          .select({ turnId: transcript_turn_table.turnId })
          .from(transcript_turn_table)
          .where(eq(transcript_turn_table.sessionId, sessionId));

        expect({
          forked: forked.map((turn) => turn.id),
          indexed: indexed.length,
          coldKept: existsSync(cold),
          hotAbsent: existsSync(hotPathOf(dataDir, sessionId)),
        }).toStrictEqual({
          forked: ["u1", "a1"],
          indexed: 2,
          coldKept: true,
          hotAbsent: false,
        });
      }
    );
  });

  test("unseals a cold log before it appends, and keeps every fact", async () => {
    await withHarness("aify-event-unseal-", async ({ dataDir, runtime }) => {
      const sessionId = "session-unseal";
      await saveSession(runtime, sessionId);
      await fillHotLog(runtime, sessionId);

      const sealed = await runtime.store.compressIdleEventLogs({
        now: Date.now() + 8 * DAY_MS,
      });
      const coldBefore = existsSync(coldPathOf(dataDir, sessionId));

      // A resumed conversation writes into the same record.
      await writeUserTurn(runtime, sessionId, "u-resume", "again");

      const events = await runtime.store.listSessionEvents({
        sessionId,
        limit: 500,
      });
      const seqs = events.map((event) => event.seq);

      expect({
        sealed,
        coldBefore,
        hotAfter: existsSync(hotPathOf(dataDir, sessionId)),
        coldAfter: existsSync(coldPathOf(dataDir, sessionId)),
        monotonic:
          JSON.stringify(seqs) ===
          JSON.stringify(seqs.toSorted((l, r) => l - r)),
        unique: new Set(seqs).size === seqs.length,
        kept: seqs.length >= 11,
      }).toStrictEqual({
        sealed: 1,
        coldBefore: true,
        hotAfter: true,
        coldAfter: false,
        monotonic: true,
        unique: true,
        kept: true,
      });
    });
  });

  test("reads a cold log from disk after a restart", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "aify-event-restart-"));
    const dataDir = path.join(dir, "data");
    const db = createDb({ url: `file:${path.join(dir, "test.db")}` });
    await migrateDb(db);

    try {
      const first = createServerRuntime({ db, dataDir });
      await first.start();
      const sessionId = "session-restart";
      await saveSession(first, sessionId);
      await writeUserTurn(first, sessionId, "u1", "what is the plan?");
      await writeAnswerTurn(first, sessionId, "a1", "u1", "the plan");
      await fillHotLog(first, sessionId);
      await first.store.compressIdleEventLogs({
        now: Date.now() + 8 * DAY_MS,
      });
      const cold = coldPathOf(dataDir, sessionId);
      await first.stop();

      // The second runtime starts with no cache, so it reads the cold file
      // from disk and must not inflate it.
      const second = createServerRuntime({ db, dataDir });
      try {
        await second.start();
        const branch = await second.store.getBranchTurns(sessionId);
        const steps = await second.store.listTurnSteps({
          sessionId,
          turnId: "a1",
        });

        expect({
          turns: branch.map((turn) => turn.id),
          steps: steps.steps.length,
          coldKept: existsSync(cold),
        }).toStrictEqual({ turns: ["u1", "a1"], steps: 1, coldKept: true });
      } finally {
        await second.stop();
      }
    } finally {
      closeDb(db);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rebuilds a cold log from disk in a fresh process", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "aify-event-cold-rebuild-"));
    const dataDir = path.join(dir, "data");
    const db = createDb({ url: `file:${path.join(dir, "test.db")}` });
    await migrateDb(db);

    try {
      const first = createServerRuntime({ db, dataDir });
      await first.start();
      const sessionId = "session-cold-rebuild";
      await saveSession(first, sessionId);
      await writeUserTurn(first, sessionId, "u1", "what is the plan?");
      await writeAnswerTurn(first, sessionId, "a1", "u1", "the plan");
      await fillHotLog(first, sessionId);
      await first.store.compressIdleEventLogs({
        now: Date.now() + 8 * DAY_MS,
      });
      const cold = coldPathOf(dataDir, sessionId);
      await first.stop();

      // The idle pass is off, so this process reads no log before the rebuild:
      // the cold file must be decompressed here, not served from a warm cache.
      const second = createServerRuntime({
        db,
        dataDir,
        compressIdleDays: 0,
      });
      try {
        await second.start();
        // Only the record can rebuild these turns now.
        await db.delete(turn_table).where(eq(turn_table.sessionId, sessionId));

        const rebuilt = await second.store.rebuildTurns(sessionId);

        expect({
          ids: rebuilt.map((turn) => turn.id),
          sessionIds: rebuilt.map((turn) => turn.sessionId),
          statuses: rebuilt.map((turn) => turn.status),
          stepCounts: rebuilt.map((turn) => turn.summary?.stepCount),
          answerStepSeq: rebuilt[1]?.summary?.answerStepSeq,
          coldKept: existsSync(cold),
        }).toStrictEqual({
          ids: ["u1", "a1"],
          sessionIds: [sessionId, sessionId],
          statuses: ["done", "done"],
          stepCounts: [1, 1],
          answerStepSeq: 0,
          coldKept: true,
        });
      } finally {
        await second.stop();
      }
    } finally {
      closeDb(db);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("loses no fact when an append races the idle compression", async () => {
    await withHarness("aify-event-seal-race-", async ({ dataDir, runtime }) => {
      const sessionId = "session-seal-race";
      await saveSession(runtime, sessionId);
      await fillHotLog(runtime, sessionId);

      const appends = Array.from(
        { length: 8 },
        async (_, index) =>
          await runtime.store.appendSessionEvent({
            sessionId,
            event: {
              type: "action",
              at: 1000 + index,
              payload: { index },
            },
          })
      );
      const [numbers, sealed] = await Promise.all([
        Promise.all(appends),
        runtime.store.compressIdleEventLogs({
          now: Date.now() + 8 * DAY_MS,
        }),
      ]);

      const events = await runtime.store.listSessionEvents({
        sessionId,
        limit: 500,
      });
      const seqs = events.map((event) => event.seq);

      expect({
        sealed,
        appended: numbers.toSorted((left, right) => left - right),
        count: seqs.length,
        contiguous: seqs.every((seq, index) => seq === index + 1),
        // A seal and an unseal both leave exactly one primary file.
        oneFile:
          existsSync(hotPathOf(dataDir, sessionId)) !==
          existsSync(coldPathOf(dataDir, sessionId)),
      }).toStrictEqual({
        sealed: 1,
        appended: [121, 122, 123, 124, 125, 126, 127, 128],
        count: 128,
        contiguous: true,
        oneFile: true,
      });
    });
  });

  test("serializes concurrent writes so seq and step positions stay stable", async () => {
    await withHarness(
      "aify-event-concurrent-",
      async ({ dataDir, runtime }) => {
        const sessionId = "session-concurrent";
        await saveSession(runtime, sessionId);
        await runtime.store.beginTurn({
          turn: {
            id: "a-concurrent",
            sessionId,
            type: "assistant",
            metadata: {},
            parentId: null,
            runId: "run-1",
            createdAt: new Date(1),
            content: {
              ...assistantTurn("a-concurrent", []),
              status: "streaming",
              createdAt: 1,
            },
          },
        });

        const stepWrite = (stepId: string, text: string) => ({
          stepId,
          turnId: "a-concurrent",
          sessionId,
          seq: 0,
          streamId: "run-1",
          type: "assistant" as const,
          status: "done" as const,
          content: assistantStep(stepId, { text }),
          createdAt: new Date(2),
          updatedAt: new Date(2),
        });

        await Promise.all([
          runtime.store.saveStep(stepWrite("s-shared", "first")),
          runtime.store.saveStep(stepWrite("s-shared", "second")),
          runtime.store.saveStep(stepWrite("s-other", "other")),
          runtime.store.startRun({
            sessionId,
            runId: "run-2",
            trigger: "host",
            at: 3,
          }),
        ]);

        const events = await runtime.store.listSessionEvents({
          sessionId,
          limit: 500,
        });
        const seqs = events.map((event) => event.seq);
        const positions = events
          .filter(
            (event) =>
              event.type === "step.settle" && event.stepId === "s-shared"
          )
          .map((event) => event.stepSeq);

        expect({
          monotonic:
            JSON.stringify(seqs) ===
            JSON.stringify(seqs.toSorted((left, right) => left - right)),
          unique: new Set(seqs).size === seqs.length,
          sharedPositions: [...new Set(positions)],
          sharedSnapshots: positions.length,
        }).toStrictEqual({
          monotonic: true,
          unique: true,
          sharedPositions: [0],
          sharedSnapshots: 2,
        });

        // The hot file that a reader opens holds the same facts.
        expect(existsSync(hotPathOf(dataDir, sessionId))).toBeTruthy();
      }
    );
  });

  test("resolves a crashed transition in favor of the hot file", async () => {
    await withHarness("aify-event-dual-", async ({ dataDir, runtime }) => {
      const sessionId = "session-dual";
      const line = JSON.stringify({
        seq: 1,
        type: "action",
        v: 1,
        at: 1,
        payload: { kind: "kept" },
      });
      const dir = path.join(dataDir, "sessions", sessionId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(hotPathOf(dataDir, sessionId), `${line}\n`, {
        encoding: "utf-8",
      });
      // A seal that stopped after the rename, and a replace that never
      // landed.
      writeFileSync(coldPathOf(dataDir, sessionId), Buffer.from("not zstd"));
      writeFileSync(path.join(dir, "events.jsonl.tmp"), Buffer.from("half"));

      const events = await runtime.store.listSessionEvents({ sessionId });

      expect({
        seqs: events.map((event) => event.seq),
        coldAbsent: existsSync(coldPathOf(dataDir, sessionId)),
        tempLeftover: readdirSync(dir).find((name) => name.endsWith(".tmp")),
      }).toStrictEqual({
        seqs: [1],
        coldAbsent: false,
        tempLeftover: undefined,
      });
    });
  });

  test("truncates a torn trailing line and keeps the facts before it", async () => {
    await withHarness("aify-event-torn-", async ({ dataDir, runtime }) => {
      const sessionId = "session-torn";
      const line = JSON.stringify({
        seq: 1,
        type: "action",
        v: 1,
        at: 1,
        payload: { kind: "kept" },
      });
      const hot = hotPathOf(dataDir, sessionId);
      mkdirSync(path.join(dataDir, "sessions", sessionId), {
        recursive: true,
      });
      writeFileSync(hot, `${line}\n{"seq":2,"type":"act`, {
        encoding: "utf-8",
      });

      const events = await runtime.store.listSessionEvents({ sessionId });
      expect(events.map((event) => event.seq)).toStrictEqual([1]);
      expect(readFileSync(hot, "utf-8")).toBe(`${line}\n`);

      // The record continues from the last complete fact.
      await expect(
        runtime.store.appendSessionEvent({
          sessionId,
          event: { type: "action", at: 2, payload: { kind: "next" } },
        })
      ).resolves.toBe(2);
    });
  });

  test("truncates a malformed final line and keeps the facts before it", async () => {
    await withHarness("aify-event-tail-", async ({ dataDir, runtime }) => {
      const sessionId = "session-tail";
      const line = JSON.stringify({
        seq: 1,
        type: "action",
        v: 1,
        at: 1,
        payload: { kind: "kept" },
      });
      const hot = hotPathOf(dataDir, sessionId);
      mkdirSync(path.join(dataDir, "sessions", sessionId), {
        recursive: true,
      });
      // The write stopped after its newline, so the line looks complete.
      writeFileSync(hot, `${line}\n{"seq":2,"broken\n`, {
        encoding: "utf-8",
      });

      const events = await runtime.store.listSessionEvents({ sessionId });

      expect({
        seqs: events.map((event) => event.seq),
        file: readFileSync(hot, "utf-8"),
      }).toStrictEqual({ seqs: [1], file: `${line}\n` });
    });
  });

  test("throws on corruption in the middle of a hot log", async () => {
    await withHarness("aify-event-corrupt-", async ({ dataDir, runtime }) => {
      const sessionId = "session-corrupt";
      const good = JSON.stringify({
        seq: 2,
        type: "action",
        v: 1,
        at: 2,
        payload: {},
      });
      mkdirSync(path.join(dataDir, "sessions", sessionId), {
        recursive: true,
      });
      writeFileSync(
        hotPathOf(dataDir, sessionId),
        `{"seq":1,"broken\n${good}\n`,
        { encoding: "utf-8" }
      );

      await expect(
        runtime.store.listSessionEvents({ sessionId })
      ).rejects.toThrow(/corrupt/u);
    });
  });

  test("throws when a cold log is not zstd", async () => {
    await withHarness(
      "aify-event-cold-garbage-",
      async ({ dataDir, runtime }) => {
        const sessionId = "session-cold-garbage";
        mkdirSync(path.join(dataDir, "sessions", sessionId), {
          recursive: true,
        });
        writeFileSync(coldPathOf(dataDir, sessionId), Buffer.from("not zstd"));

        await expect(
          runtime.store.listSessionEvents({ sessionId })
        ).rejects.toThrow(/corrupt/u);
      }
    );
  });

  test("throws when a cold log ends with a partial line", async () => {
    await withHarness(
      "aify-event-cold-partial-",
      async ({ dataDir, runtime }) => {
        const sessionId = "session-cold-partial";
        const bytes = Buffer.from(
          '{"seq":1,"type":"action","v":1,"at":1,"payload":{}}\n{"seq":2,"type":"act'
        );
        mkdirSync(path.join(dataDir, "sessions", sessionId), {
          recursive: true,
        });
        writeFileSync(coldPathOf(dataDir, sessionId), zstdCompressSync(bytes));

        await expect(
          runtime.store.listSessionEvents({ sessionId })
        ).rejects.toThrow(/partial line/u);
      }
    );
  });

  test("removes a cold temporary file that a crashed seal left", async () => {
    await withHarness("aify-event-cold-tmp-", async ({ dataDir, runtime }) => {
      const sessionId = "session-cold-tmp";
      const dir = path.join(dataDir, "sessions", sessionId);
      const line = JSON.stringify({
        seq: 1,
        type: "action",
        v: 1,
        at: 1,
        payload: { kind: "kept" },
      });
      mkdirSync(dir, { recursive: true });
      writeFileSync(hotPathOf(dataDir, sessionId), `${line}\n`);
      writeFileSync(path.join(dir, "events.jsonl.zst.tmp"), "half");

      const events = await runtime.store.listSessionEvents({ sessionId });

      expect({
        seqs: events.map((event) => event.seq),
        tempLeftover: readdirSync(dir).find((name) => name.endsWith(".tmp")),
      }).toStrictEqual({ seqs: [1], tempLeftover: undefined });
    });
  });

  test("reconciles a crash between the facts and their rows before recovery", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "aify-event-reconcile-"));
    const dataDir = path.join(dir, "data");
    const db = createDb({ url: `file:${path.join(dir, "test.db")}` });
    await migrateDb(db);

    try {
      const first = createServerRuntime({ db, dataDir });
      await first.start();
      await saveSession(first, "session-crashed");
      await first.store.beginTurn({
        turn: {
          id: "a-crashed",
          sessionId: "session-crashed",
          type: "assistant",
          metadata: {},
          parentId: null,
          runId: "run-crashed",
          createdAt: new Date(1),
          content: {
            ...assistantTurn("a-crashed", []),
            status: "streaming",
            createdAt: 1,
          },
        },
      });
      // The crash lands between the record and the row.
      await db
        .delete(turn_table)
        .where(eq(turn_table.sessionId, "session-crashed"));
      await db
        .update(session_table)
        .set({ activeStreamId: "stream-crashed", status: "running" })
        .where(eq(session_table.id, "session-crashed"));
      await first.stop();

      const second = createServerRuntime({ db, dataDir });
      try {
        const report = await second.start();

        // Only a row reconciled from the record can give recovery a turn to
        // settle, so the run outcome proves the order of the two steps.
        expect(
          report.recovered.find(
            (outcome) => outcome.sessionId === "session-crashed"
          )
        ).toStrictEqual({
          sessionId: "session-crashed",
          settledTurnId: "a-crashed",
        });

        const branch = await second.store.getBranchTurns("session-crashed");
        expect(branch.map((turn) => turn.id)).toStrictEqual(["a-crashed"]);
        expect(branch[0]?.status).toBe("error");
      } finally {
        await second.stop();
      }
    } finally {
      closeDb(db);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
