/**
 * Turn Usage, Turn Performance, and Context Occupancy, read back from the record.
 *
 * Two seams meet here. A real run against the fake provider proves that one turn
 * settles the numbers of every step it kept, and that the record rebuilds the
 * same turn. Seeded rows prove that a paginated read states the totals of the
 * turns a reader has not loaded, without a second query, and that a Fork's
 * inherited turns are counted once.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  addTurnToBranchMetrics,
  emptyBranchMetrics,
  mergeBranchMetrics,
  unrecordedRequestOf,
} from "@workspace/agent-client";
import type {
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentToolSet,
  AgentTurn,
  TranscriptTurnItem,
} from "@workspace/agent-client";
import type { TurnRecord } from "@workspace/agent/store";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider } from "@workspace/agent/testing";
import { turn_table } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import type { TestServer } from "./helpers";
import { createTestServer } from "./helpers";

let server: TestServer;
let fakeProvider: FakeProvider;

const TEST_MODEL = { providerId: "test-provider", modelId: "test-model" };
const RUN_SESSION = "metrics-run-session";
const PAGE_SESSION = "metrics-page-session";

/** A row without the field that describes when it was last written. */
function comparable(turn: TurnRecord) {
  const { updatedAt: _updatedAt, ...rest } = turn;
  return rest;
}

/** One completed assistant step that reports its own tokens and timing. */
function countedStep(id: string, at: number): AgentAssistantStep<AgentToolSet> {
  return {
    id,
    type: "assistant",
    createdAt: at,
    completedAt: at + 1,
    status: "done",
    request: unrecordedRequestOf("test-model"),
    content: [{ type: "text", text: id, state: "done", createdAt: at }],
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
  } as AgentAssistantStep<AgentToolSet>;
}

/** A settled assistant turn whose header holds the facts of one counted step. */
function settledTurn(id: string, at: number): AgentTurn<AgentToolSet> {
  const turn: AgentAssistantTurn<AgentToolSet> = {
    id,
    type: "assistant",
    createdAt: at,
    completedAt: at + 1000,
    status: "done",
    content: [countedStep(`${id}-step`, at)],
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
    performance: {
      durationMs: 1000,
      modelTimeMs: 900,
      toolTimeMs: 0,
      timeToFirstOutputMs: 100,
      outputStreamMs: 1000,
      outputTokensPerSecond: 40,
      stepCount: 1,
      model: "test-model",
    },
    contextTokens: 100,
  };

  return turn;
}

/** The totals of a page's turns, read the way the client reads them. */
function pageTotals(items: readonly TranscriptTurnItem[]) {
  let metrics = emptyBranchMetrics();

  for (const item of items) {
    if (item.type !== "assistant") {
      continue;
    }
    metrics = addTurnToBranchMetrics(metrics, {
      usage: item.detail.usage,
      performance: item.detail.performance,
    });
  }

  return metrics;
}

describe("turn metrics in the record", () => {
  beforeAll(async () => {
    fakeProvider = await startFakeProvider({
      scenario: "usage-edit-then-answer",
    });
    server = await createTestServer("aify-turn-metrics-");
    vi.stubEnv("HOME", server.dir);

    await server.client.setting.update({
      providers: [
        {
          active: true,
          apiKey: "test",
          baseURL: fakeProvider.baseURL,
          id: TEST_MODEL.providerId,
          models: [{ active: true, id: TEST_MODEL.modelId, name: "Test" }],
          name: "Test",
          protocol: "openai-chat",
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

  test("a multi-step run settles every step's numbers, and the record rebuilds them", async () => {
    const projectDir = path.join(server.dir, "project");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      path.join(projectDir, "notes.md"),
      "first line\nsecond line\nthird line\n"
    );

    const project = await server.client.project.create({
      additionalDirs: [],
      name: "metrics project",
      primaryDir: projectDir,
    });
    if (project === null) {
      throw new Error("the project was not created");
    }

    const now = Date.now();
    await server.client.session.createSession({
      approvalPolicy: "unrestricted",
      model: TEST_MODEL,
      projectId: project.id,
      sessionId: RUN_SESSION,
      turns: [
        {
          content: [
            {
              content: [{ createdAt: now, text: "Edit it", type: "text" }],
              createdAt: now,
              id: "u1-step",
              status: "done",
              type: "user",
            },
          ],
          createdAt: now,
          id: "u1",
          status: "done",
          type: "user",
        },
      ],
    });

    await vi.waitFor(
      async () => {
        const session = await server.runtime.store.getSessionById(RUN_SESSION);
        if (session?.status !== "done") {
          throw new Error(`the run is not settled yet: ${session?.status}`);
        }
      },
      { interval: 50, timeout: 20_000 }
    );

    const rows = await server.runtime.store.getBranchTurns(RUN_SESSION);
    const answer = rows.at(-1)?.content;
    if (answer?.type !== "assistant") {
      throw new Error("the run wrote no assistant turn");
    }

    // Two model steps: the tool call, then the answer. The title call is a step
    // of the same turn, and it must not enter the total.
    expect({
      contextTokens: answer.contextTokens,
      model: answer.performance?.model,
      stepCount: answer.performance?.stepCount,
      usage: answer.usage?.totalTokens,
    }).toStrictEqual({
      contextTokens: 300,
      model: TEST_MODEL.modelId,
      stepCount: 2,
      usage: 530,
    });
    expect(answer.performance?.durationMs).toBeGreaterThan(0);

    const events = await server.runtime.store.listSessionEvents({
      sessionId: RUN_SESSION,
    });
    const settle = events.find(
      (event) => event.type === "turn.settle" && event.turnId === answer.id
    );
    expect(settle?.payload).toMatchObject({
      contextTokens: 300,
      usage: { totalTokens: 530 },
    });

    // The rows are a read model. Delete them; the record still rebuilds the
    // same header, including the numbers this change added.
    await server.db
      .delete(turn_table)
      .where(eq(turn_table.sessionId, RUN_SESSION));

    const rebuilt = await server.runtime.store.rebuildTurns(RUN_SESSION);

    expect(rebuilt.map(comparable)).toStrictEqual(rows.map(comparable));
  }, 40_000);

  test("a page states the totals of the turns older than it", async () => {
    const { store } = server.runtime;
    await store.saveSession({
      id: PAGE_SESSION,
      title: "pages",
      metadata: {},
      projectId: null,
    });

    for (let index = 1; index <= 60; index += 1) {
      const id = `a${index}`;
      await store.saveTurn(
        {
          content: settledTurn(id, index * 1000),
          createdAt: new Date(index * 1000),
          id,
          metadata: {},
          parentId: index === 1 ? null : `a${index - 1}`,
          sessionId: PAGE_SESSION,
          type: "assistant",
        },
        { head: true }
      );
    }

    const all = await server.client.session.listSessionTranscript({
      limit: 100,
      sessionId: PAGE_SESSION,
    });
    const full = pageTotals(all.items);
    expect(full.turnCount).toBe(60);
    expect(full.usage?.totalTokens).toBe(6000);

    // The default page is 50 turns, which is the boundary a long session really
    // crosses: the first read leaves 10 turns older than the page.
    const newest = await server.client.session.listSessionTranscript({
      sessionId: PAGE_SESSION,
    });
    const older = await server.client.session.listSessionTranscript({
      beforeTurnId: newest.nextBeforeTurnId,
      sessionId: PAGE_SESSION,
    });

    // The prefix is replaced as the reader loads older turns, not added to, so
    // every step of the walk still sums the whole branch.
    let loaded = emptyBranchMetrics();
    for (const page of [newest, older]) {
      loaded = mergeBranchMetrics(loaded, pageTotals(page.items));
      const total = mergeBranchMetrics(
        page.unloadedMetrics ?? emptyBranchMetrics(),
        loaded
      );
      expect({
        ttftCount: total.ttftCount,
        turnCount: total.turnCount,
        usage: total.usage?.totalTokens,
      }).toStrictEqual({ ttftCount: 60, turnCount: 60, usage: 6000 });
    }

    expect({
      hasMore: older.hasMore,
      newerPageSize: newest.items.length,
      olderPageSize: older.items.length,
      newestPrefix: newest.unloadedMetrics?.turnCount,
      olderPrefix: older.unloadedMetrics,
    }).toStrictEqual({
      hasMore: false,
      newerPageSize: 50,
      olderPageSize: 10,
      newestPrefix: 10,
      olderPrefix: undefined,
    });
  });

  test("a cursor whose turn is gone still states the oldest page and its totals", async () => {
    const page = await server.client.session.listSessionTranscript({
      beforeTurnId: "a-turn-a-compaction-replaced",
      limit: 5,
      sessionId: PAGE_SESSION,
    });

    const visible = page.items.filter((item) => item.type === "assistant");
    expect(visible.map((item) => item.id)).toStrictEqual([
      "a56",
      "a57",
      "a58",
      "a59",
      "a60",
    ]);

    const total = mergeBranchMetrics(
      page.unloadedMetrics ?? emptyBranchMetrics(),
      pageTotals(visible)
    );
    expect({
      hasMore: page.hasMore,
      total: total.usage?.totalTokens,
      turnCount: total.turnCount,
    }).toStrictEqual({ hasMore: true, total: 6000, turnCount: 60 });
  });

  test("a fork's totals cover its inherited turns and nothing after the fork", async () => {
    const { sessionId } = await server.runtime.agentRunner.fork(
      PAGE_SESSION,
      "a9"
    );

    const page = await server.client.session.listSessionTranscript({
      limit: 3,
      sessionId,
    });

    // a1..a9 are inherited; a10..a12 came after the fork and never enter it.
    const visible = page.items.filter((item) => item.type === "assistant");
    expect(visible.map((item) => item.id)).toStrictEqual(["a7", "a8", "a9"]);
    expect(page.unloadedMetrics?.turnCount).toBe(6);

    const total = mergeBranchMetrics(
      page.unloadedMetrics ?? emptyBranchMetrics(),
      pageTotals(visible)
    );
    expect(total.turnCount).toBe(9);
    expect(total.usage?.totalTokens).toBe(900);
  });
});

describe("a provider that states no counts", () => {
  let bare: TestServer;
  let bareProvider: FakeProvider;

  beforeAll(async () => {
    bareProvider = await startFakeProvider({
      scenario: {
        name: "no-counts",
        rules: [
          { when: { stream: false }, answer: "A title" },
          { answer: "The answer states no counts." },
        ],
      },
    });
    bare = await createTestServer("aify-turn-metrics-none-");
    vi.stubEnv("HOME", bare.dir);

    await bare.client.setting.update({
      providers: [
        {
          active: true,
          apiKey: "test",
          baseURL: bareProvider.baseURL,
          id: TEST_MODEL.providerId,
          models: [{ active: true, id: TEST_MODEL.modelId, name: "Test" }],
          name: "Test",
          protocol: "openai-chat",
        },
      ],
    });
  });

  afterAll(async () => {
    try {
      await bare.close();
    } finally {
      await bareProvider.close();
    }
  });

  test("the turn settles without a usage", async () => {
    const projectDir = path.join(bare.dir, "project");
    mkdirSync(projectDir, { recursive: true });

    const project = await bare.client.project.create({
      additionalDirs: [],
      name: "bare project",
      primaryDir: projectDir,
    });
    if (project === null) {
      throw new Error("the project was not created");
    }

    const now = Date.now();
    await bare.client.session.createSession({
      approvalPolicy: "unrestricted",
      model: TEST_MODEL,
      projectId: project.id,
      sessionId: RUN_SESSION,
      turns: [
        {
          content: [
            {
              content: [{ createdAt: now, text: "Answer me", type: "text" }],
              createdAt: now,
              id: "u1-step",
              status: "done",
              type: "user",
            },
          ],
          createdAt: now,
          id: "u1",
          status: "done",
          type: "user",
        },
      ],
    });

    await vi.waitFor(
      async () => {
        const session = await bare.runtime.store.getSessionById(RUN_SESSION);
        if (session?.status !== "done") {
          throw new Error(`the run is not settled yet: ${session?.status}`);
        }
      },
      { interval: 50, timeout: 20_000 }
    );

    const rows = await bare.runtime.store.getBranchTurns(RUN_SESSION);
    const answer = rows.at(-1)?.content;
    if (answer?.type !== "assistant") {
      throw new Error("the run wrote no assistant turn");
    }

    expect({
      contextTokens: answer.contextTokens,
      stepCount: answer.performance?.stepCount,
      usage: answer.usage,
    }).toStrictEqual({
      contextTokens: undefined,
      stepCount: 1,
      usage: undefined,
    });
  }, 40_000);
});
