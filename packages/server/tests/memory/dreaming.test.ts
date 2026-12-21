import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { MemoryDreamOutcome, RunDreamingInput } from "@workspace/agent";
import type {
  AgentToolSet,
  AgentTurn,
  MemoryScopeRef,
} from "@workspace/agent-client";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import {
  closeDb,
  createDb,
  migrateDb,
  session_memory_state_table,
} from "@workspace/db";
import type { ModelRef } from "@workspace/shared/model";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createDataPaths } from "../../src/config";
import type { MemoryLifecycleEvent } from "../../src/memory/adapter";
import {
  MemoryDreamBusyError,
  PinnedMemoryProtectedError,
} from "../../src/memory/adapter";
import { createMarkdownDreamingAdapter } from "../../src/memory/markdown-dreaming";
import { createDreamRunRepository } from "../../src/memory/markdown-dreaming/dream-run.repository";
import { createDreamingService } from "../../src/memory/markdown-dreaming/dreaming.service";
import { ScopedMemoryStore } from "../../src/memory/markdown-dreaming/scoped-memory-store";
import { createMemorySnapshotFreezer } from "../../src/memory/snapshot-freezer";
import { createBotRepository } from "../../src/routers/bot/bot.repository";
import { createBotService } from "../../src/routers/bot/bot.service";
import { createProjectRepository } from "../../src/routers/project/project.repository";
import type { UserSettings } from "../../src/routers/settings/settings.schema";
import { USER_SETTINGS_DEFAULTS } from "../../src/routers/settings/settings.schema";
import { SQLiteStore } from "../../src/storage/sqlite-store";

let tempDir: string;
let db: ReturnType<typeof createDb>;
let store: SQLiteStore;
let bots: BotRepository;
let projects: ReturnType<typeof createProjectRepository>;
let paths: ReturnType<typeof createDataPaths>;
let clockMs = 1_700_000_000_000;
let memoryLifecycleEvent:
  | ((event: MemoryLifecycleEvent) => Promise<void> | void)
  | undefined;

type BotRepository = ReturnType<typeof createBotRepository>;

const DEFAULT_MODEL: ModelRef = {
  providerId: "p-default",
  modelId: "m-default",
};
const BOT_MODEL: ModelRef = { providerId: "p-bot", modelId: "m-bot" };
const MEMORY_MODEL: ModelRef = { providerId: "p-mem", modelId: "m-mem" };

const textTurn = (
  id: string,
  type: "user" | "assistant",
  text: string
): AgentTurn<AgentToolSet> =>
  ({
    id,
    type,
    createdAt: Date.now(),
    status: "done",
    content: [
      {
        id: `${id}-step`,
        type,
        createdAt: Date.now(),
        status: "done",
        content: [
          type === "assistant"
            ? { type: "text", text, state: "done", createdAt: Date.now() }
            : { type: "text", text, createdAt: Date.now() },
        ],
      },
    ],
  }) as unknown as AgentTurn<AgentToolSet>;

async function seedMainSession(input: {
  sessionId: string;
  botId?: string;
  projectId?: string | null;
  turns: { id: string; type: "user" | "assistant"; text: string }[];
}) {
  await store.saveSession({
    id: input.sessionId,
    botId: input.botId ?? DEFAULT_BOT_ID,
    ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
    kind: "main",
    title: input.sessionId,
    metadata: {},
  });
  let parentId: string | null = null;
  for (const turn of input.turns) {
    await store.saveTurn(
      {
        id: turn.id,
        sessionId: input.sessionId,
        type: turn.type,
        parentId,
        createdAt: new Date(clockMs),
        content: textTurn(turn.id, turn.type, turn.text),
      },
      { head: true }
    );
    parentId = turn.id;
  }
}

describe("DreamingService & MarkdownDreamingAdapter", () => {
  beforeEach(async () => {
    clockMs = 1_700_000_000_000;
    tempDir = mkdtempSync(path.join(tmpdir(), "aify-dreaming-"));
    const dataDir = path.join(tempDir, "data");
    paths = createDataPaths(dataDir);
    db = createDb({ url: `file:${path.join(tempDir, "test.db")}` });
    await migrateDb(db);
    memoryLifecycleEvent = undefined;
    store = new SQLiteStore(db, {
      onMemoryLifecycleEvent: (event) => memoryLifecycleEvent?.(event),
    });
    bots = createBotRepository(db);
    projects = createProjectRepository(db);

    const botService = createBotService({
      bots,
      projects,
      settings: {
        getUserSettings: () =>
          Promise.resolve({
            ...USER_SETTINGS_DEFAULTS,
            defaultModel: DEFAULT_MODEL,
          }),
      } as unknown as Parameters<typeof createBotService>[0]["settings"],
      store,
      sessionHost: {
        findLiveSessionId: () => Promise.resolve(null),
      } as unknown as Parameters<typeof createBotService>[0]["sessionHost"],
      mcpHost: {} as Parameters<typeof createBotService>[0]["mcpHost"],
      paths,
      notifyBotsChanged: () => {},
    });
    await botService.ensureDefaultBot();
  });

  afterEach(() => {
    closeDb(db);
    rmSync(tempDir, { force: true, recursive: true });
  });

  test("batches idle main sessions into one pass and updates multiple scopes", async () => {
    const projectDir = path.join(tempDir, "proj");
    await projects.create({
      id: "proj-1",
      name: "Proj 1",
      primaryDir: projectDir,
      additionalDirs: [],
    });

    await seedMainSession({
      sessionId: "s-idle-1",
      projectId: "proj-1",
      turns: [
        { id: "t1", type: "user", text: "a".repeat(250) },
        {
          id: "t2",
          type: "assistant",
          text: "Remember workspace builds with pnpm.",
        },
      ],
    });
    await seedMainSession({
      sessionId: "s-idle-2",
      projectId: "proj-1",
      turns: [{ id: "t3", type: "user", text: "b".repeat(250) }],
    });

    clockMs = Date.now() + 20 * 60 * 1000;
    const fileStore = new ScopedMemoryStore({ paths });
    const freezer = createMemorySnapshotFreezer(db, { now: () => clockMs });
    const dreamRepo = createDreamRunRepository(db);
    const runnerCalls: RunDreamingInput[] = [];

    const service = createDreamingService({
      repo: dreamRepo,
      store: fileStore,
      freezer,
      bots,
      settings: {
        getUserSettings: () =>
          Promise.resolve({
            ...USER_SETTINGS_DEFAULTS,
            defaultModel: DEFAULT_MODEL,
          }),
      },
      sessions: store,
      runner: {
        runDreaming: async (input) => {
          runnerCalls.push(input);
          await fileStore.write(
            { scope: "operator", scopeId: "operator" },
            {
              path: "MEMORY.md",
              content: "- Prefer Chinese replies\n",
              caller: "dream",
            }
          );
          await fileStore.write(
            { scope: "bot", scopeId: DEFAULT_BOT_ID },
            {
              path: "MEMORY.md",
              content: "- Verify before reply\n",
              caller: "dream",
            }
          );
          await fileStore.write(
            { scope: "project", scopeId: "proj-1" },
            {
              path: "arch.md",
              content: "# Arch\npnpm workspace\n",
              caller: "dream",
            }
          );
          return {
            sessionId: "dream-sess-1",
            status: "done",
            text: "Updated operator, bot, and project notes.",
            usage: { inputTokens: 120, outputTokens: 45, totalTokens: 165 },
          };
        },
      },
      now: () => clockMs,
    });

    const runs = await service.scanIdle();

    expect(runnerCalls).toHaveLength(1);
    expect({
      runCount: runs.length,
      status: runs[0]?.status,
      sessionIds: [...(runs[0]?.sessionIds ?? [])].toSorted(),
      changedFiles: runs[0]?.changedFiles,
      totalTokens: runs[0]?.usage?.totalTokens,
    }).toStrictEqual({
      runCount: 1,
      status: "done",
      sessionIds: ["s-idle-1", "s-idle-2"],
      changedFiles: [
        "bot:default/MEMORY.md",
        "operator:operator/MEMORY.md",
        "project:proj-1/arch.md",
      ],
      totalTokens: 165,
    });
    await expect(freezer.getDreamedWatermark("s-idle-1")).resolves.toBe(2);
    await expect(freezer.getDreamedWatermark("s-idle-2")).resolves.toBe(1);
  });

  test("starts automatic idle dreaming from the scheduler timer", async () => {
    await seedMainSession({
      sessionId: "s-idle-timer",
      turns: [
        {
          id: "timer-1",
          type: "user",
          text: "Remember that the release checklist needs two approvals from the on-call operators, and each approval must name the migration owner plus the rollback owner before any production change starts, so every deployment leaves a clear audit trail for the next reviewer and the overnight team.",
        },
      ],
    });
    const freezer = createMemorySnapshotFreezer(db);
    const dreamRepo = createDreamRunRepository(db);
    let calls = 0;
    const service = createDreamingService({
      repo: dreamRepo,
      store: new ScopedMemoryStore({ paths }),
      freezer,
      bots,
      settings: {
        getUserSettings: () =>
          Promise.resolve({
            ...USER_SETTINGS_DEFAULTS,
            defaultModel: DEFAULT_MODEL,
          }),
      },
      sessions: store,
      runner: {
        runDreaming: () => {
          calls += 1;
          return Promise.resolve({
            sessionId: "dream-idle-timer",
            status: "done",
            text: "Automatic idle Dreaming finished.",
            usage: { inputTokens: 40, outputTokens: 10, totalTokens: 50 },
          });
        },
      },
      idleThresholdMs: 0,
      scanIntervalMs: 20,
      now: () => Date.now(),
    });

    service.start();
    try {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        if (calls > 0) {
          break;
        }
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 10);
        });
      }
    } finally {
      await service.stop();
    }

    expect(calls).toBe(1);
    const runs = await dreamRepo.list({});
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      trigger: "idle",
      status: "done",
      sessionIds: ["s-idle-timer"],
    });
    await expect(freezer.getDreamedWatermark("s-idle-timer")).resolves.toBe(1);
  });

  test("skips trivial deltas below 200 chars with zero tool calls and zero LLM calls", async () => {
    await seedMainSession({
      sessionId: "s-tiny",
      turns: [
        { id: "tiny-1", type: "user", text: "hi" },
        { id: "tiny-2", type: "assistant", text: "hello" },
      ],
    });

    clockMs = Date.now() + 20 * 60 * 1000;
    let llmCalls = 0;
    const freezer = createMemorySnapshotFreezer(db, { now: () => clockMs });
    const service = createDreamingService({
      repo: createDreamRunRepository(db),
      store: new ScopedMemoryStore({ paths }),
      freezer,
      bots,
      settings: {
        getUserSettings: () =>
          Promise.resolve({
            ...USER_SETTINGS_DEFAULTS,
            defaultModel: DEFAULT_MODEL,
          }),
      },
      sessions: store,
      runner: {
        runDreaming: () => {
          llmCalls += 1;
          return Promise.resolve({
            sessionId: "x",
            status: "done",
            text: "",
            usage: null,
          });
        },
      },
      now: () => clockMs,
    });

    const runs = await service.scanIdle();

    expect(llmCalls).toBe(0);
    expect(runs[0]?.status).toBe("skipped");
    await expect(freezer.getDreamedWatermark("s-tiny")).resolves.toBe(2);
  });

  test("resolves memoryModel ?? bot.defaultModel ?? settings.defaultModel in order", async () => {
    await seedMainSession({
      sessionId: "s-model",
      turns: [{ id: "m1", type: "user", text: "x".repeat(250) }],
    });

    let currentSettings: UserSettings = {
      ...USER_SETTINGS_DEFAULTS,
      defaultModel: DEFAULT_MODEL,
      memoryModel: MEMORY_MODEL,
    };
    const seenModels: ModelRef[] = [];
    const freezer = createMemorySnapshotFreezer(db, { now: () => clockMs });
    const service = createDreamingService({
      repo: createDreamRunRepository(db),
      store: new ScopedMemoryStore({ paths }),
      freezer,
      bots,
      settings: {
        getUserSettings: () => Promise.resolve(currentSettings),
      },
      sessions: store,
      runner: {
        runDreaming: (input) => {
          seenModels.push(input.model);
          return Promise.resolve({
            sessionId: "s",
            status: "done",
            text: "ok",
            usage: null,
          });
        },
      },
      now: () => clockMs,
    });

    await service.triggerManual({ scope: "bot", scopeId: DEFAULT_BOT_ID });

    currentSettings = { ...currentSettings, memoryModel: null };
    await bots.updateRow(DEFAULT_BOT_ID, { defaultModel: BOT_MODEL });
    await service.triggerManual({ scope: "bot", scopeId: DEFAULT_BOT_ID });

    await bots.updateRow(DEFAULT_BOT_ID, { defaultModel: null });
    await service.triggerManual({ scope: "bot", scopeId: DEFAULT_BOT_ID });

    expect(seenModels).toStrictEqual([MEMORY_MODEL, BOT_MODEL, DEFAULT_MODEL]);
  });

  test("rejects Dreaming writes to PINNED.md and leaves PINNED.md untouched", async () => {
    const fileStore = new ScopedMemoryStore({ paths });
    await fileStore.write(
      { scope: "bot", scopeId: DEFAULT_BOT_ID },
      {
        path: "PINNED.md",
        content: "# Critical Rule\nNever drop tables.\n",
        caller: "operator",
      }
    );
    await seedMainSession({
      sessionId: "s-pinned",
      turns: [{ id: "p1", type: "user", text: "y".repeat(250) }],
    });

    let caught: unknown;
    const freezer = createMemorySnapshotFreezer(db, { now: () => clockMs });
    const service = createDreamingService({
      repo: createDreamRunRepository(db),
      store: fileStore,
      freezer,
      bots,
      settings: {
        getUserSettings: () =>
          Promise.resolve({
            ...USER_SETTINGS_DEFAULTS,
            defaultModel: DEFAULT_MODEL,
          }),
      },
      sessions: store,
      runner: {
        runDreaming: async () => {
          try {
            await fileStore.write(
              { scope: "bot", scopeId: DEFAULT_BOT_ID },
              { path: "PINNED.md", content: "overwritten", caller: "dream" }
            );
          } catch (error) {
            caught = error;
            throw error;
          }
          return { sessionId: "d", status: "done", text: "", usage: null };
        },
      },
      now: () => clockMs,
    });

    const run = await service.triggerManual({
      scope: "bot",
      scopeId: DEFAULT_BOT_ID,
    });

    expect(caught).toBeInstanceOf(PinnedMemoryProtectedError);
    expect(run?.status).toBe("failed");
    expect(
      fileStore.readWhole(
        { scope: "bot", scopeId: DEFAULT_BOT_ID },
        "PINNED.md"
      ).content
    ).toBe("# Critical Rule\nNever drop tables.\n");
    await expect(freezer.getDreamedWatermark("s-pinned")).resolves.toBe(0);
  });

  test("preserves watermark on failed pass so the next pass retries the same turns", async () => {
    await seedMainSession({
      sessionId: "s-retry",
      turns: [{ id: "r1", type: "user", text: "z".repeat(250) }],
    });

    clockMs = Date.now() + 20 * 60 * 1000;
    let shouldFail = true;
    const prompts: string[] = [];
    const freezer = createMemorySnapshotFreezer(db, { now: () => clockMs });
    const service = createDreamingService({
      repo: createDreamRunRepository(db),
      store: new ScopedMemoryStore({ paths }),
      freezer,
      bots,
      settings: {
        getUserSettings: () =>
          Promise.resolve({
            ...USER_SETTINGS_DEFAULTS,
            defaultModel: DEFAULT_MODEL,
          }),
      },
      sessions: store,
      runner: {
        runDreaming: (input): Promise<MemoryDreamOutcome> => {
          prompts.push(input.prompt);
          if (shouldFail) {
            return Promise.resolve({
              sessionId: "d-fail",
              status: "failed",
              text: "",
              usage: null,
              error: "timeout",
            });
          }
          return Promise.resolve({
            sessionId: "d-ok",
            status: "done",
            text: "recovered",
            usage: null,
          });
        },
      },
      now: () => clockMs,
    });

    const first = await service.scanIdle();
    const watermarkAfterFail = await freezer.getDreamedWatermark("s-retry");
    shouldFail = false;
    const second = await service.scanIdle();
    const watermarkAfterSuccess = await freezer.getDreamedWatermark("s-retry");

    expect({
      firstStatus: first[0]?.status,
      watermarkAfterFail,
      secondStatus: second[0]?.status,
      watermarkAfterSuccess,
      promptsEqual:
        prompts[0]?.includes("zzzzzz") && prompts[1]?.includes("zzzzzz"),
    }).toStrictEqual({
      firstStatus: "failed",
      watermarkAfterFail: 0,
      secondStatus: "done",
      watermarkAfterSuccess: 1,
      promptsEqual: true,
    });
  });

  test("queues a pre_compact request while the Run is active and drains it after settlement", async () => {
    await seedMainSession({
      sessionId: "s-compact",
      turns: [{ id: "c1", type: "user", text: "k".repeat(250) }],
    });

    const dreamedPrompts: string[] = [];
    const adapter = createMarkdownDreamingAdapter({
      db,
      paths,
      bots,
      projects,
      settings: {
        getUserSettings: () =>
          Promise.resolve({
            ...USER_SETTINGS_DEFAULTS,
            defaultModel: DEFAULT_MODEL,
          }),
      },
      store,
      runner: {
        runDreaming: (input) => {
          dreamedPrompts.push(input.prompt);
          return Promise.resolve({
            sessionId: "d-hook",
            status: "done",
            text: "compact note",
            usage: null,
          });
        },
      },
      now: () => clockMs,
    });
    memoryLifecycleEvent = (event) => adapter.onLifecycleEvent(event);

    await store.setActiveStream("s-compact", "stream-1", {
      recordActivity: true,
    });
    await adapter.onLifecycleEvent({
      type: "session.pre_compact",
      sessionId: "s-compact",
    });
    expect(dreamedPrompts).toHaveLength(0);

    await store.clearActiveStream("s-compact", "stream-1", "done", {
      recordActivity: true,
    });
    await adapter.stop();

    const runs = await adapter.listDreamingRuns();
    expect(runs[0]?.trigger).toBe("pre_compact");
    expect(runs[0]?.status).toBe("done");
    expect(dreamedPrompts[0]).toContain("s-compact");
  });

  test("clears a queued pre_compact request when the session has no new turns", async () => {
    await seedMainSession({ sessionId: "s-compact-empty", turns: [] });
    let dreamedPrompts = 0;
    const service = createDreamingService({
      repo: createDreamRunRepository(db),
      store: new ScopedMemoryStore({ paths }),
      freezer: createMemorySnapshotFreezer(db, { now: () => clockMs }),
      bots,
      settings: {
        getUserSettings: () =>
          Promise.resolve({
            ...USER_SETTINGS_DEFAULTS,
            defaultModel: DEFAULT_MODEL,
          }),
      },
      sessions: store,
      runner: {
        runDreaming: () => {
          dreamedPrompts += 1;
          return Promise.resolve({
            sessionId: "d-empty",
            status: "done",
            text: "",
            usage: null,
          });
        },
      },
      now: () => clockMs,
    });

    service.enqueuePreCompact("s-compact-empty");
    await expect(
      service.runPendingPreCompact("s-compact-empty")
    ).resolves.toBeNull();

    await store.saveTurn(
      {
        id: "late-user",
        sessionId: "s-compact-empty",
        type: "user",
        parentId: null,
        createdAt: new Date(clockMs),
        content: textTurn("late-user", "user", "late ".repeat(50)),
      },
      { head: true }
    );
    await expect(
      service.runPendingPreCompact("s-compact-empty")
    ).resolves.toBeNull();
    expect(dreamedPrompts).toBe(0);
  });

  test("combines the host and rendered upstream digest for the frozen snapshot", async () => {
    const adapter = createMarkdownDreamingAdapter({
      db,
      paths,
      bots,
      projects,
      settings: {
        getUserSettings: () =>
          Promise.resolve({
            ...USER_SETTINGS_DEFAULTS,
            defaultModel: DEFAULT_MODEL,
          }),
      },
      store,
      runner: { runDreaming: () => Promise.resolve(null as never) },
    });
    const extension = await adapter.mountSession({
      sessionId: "s-digest",
      botId: DEFAULT_BOT_ID,
      kind: "main",
      mode: "write",
      caller: "main",
      prefixDigest: "host-digest",
      enabled: true,
    });
    if (extension === null) {
      throw new Error("Expected the Memory extension");
    }
    await extension.init({
      tool: () => {},
      instructionsSection: () => {},
      instructionsDigest: () => "rendered-digest",
      on: () => {},
    } as never);

    const rows = await db
      .select({ digest: session_memory_state_table.snapshotPrefixDigest })
      .from(session_memory_state_table)
      .where(eq(session_memory_state_table.sessionId, "s-digest"));
    expect(rows).toStrictEqual([{ digest: "host-digest:rendered-digest" }]);
  });

  test("initializes a real fork watermark over non-settled branch rows", async () => {
    await seedMainSession({
      sessionId: "s-parent",
      turns: [
        { id: "f1", type: "user", text: "inherited ".repeat(40) },
        { id: "f2", type: "assistant", text: "inherited reply ".repeat(40) },
      ],
    });
    const parent = await store.getSessionById("s-parent");
    const errorTurn = textTurn("f-error", "assistant", "failed attempt");
    errorTurn.status = "error";
    Object.assign(errorTurn.content, { status: "error" });
    await store.saveTurn(
      {
        id: errorTurn.id,
        sessionId: "s-parent",
        type: errorTurn.type,
        parentId: parent?.activeHeadId ?? "f2",
        createdAt: new Date(clockMs),
        content: errorTurn,
      },
      { head: false }
    );
    const compactionTurn = {
      id: "f-compaction",
      type: "compaction",
      createdAt: clockMs,
      status: "done",
      content: [],
    } as unknown as AgentTurn<AgentToolSet>;
    await store.saveTurn(
      {
        id: compactionTurn.id,
        sessionId: "s-parent",
        type: "compaction",
        parentId: "f-error",
        createdAt: new Date(clockMs),
        content: compactionTurn,
      },
      { head: true }
    );
    const last = textTurn("f-last", "assistant", "inherited final reply");
    await store.saveTurn(
      {
        id: last.id,
        sessionId: "s-parent",
        type: last.type,
        parentId: "f-compaction",
        createdAt: new Date(clockMs),
        content: last,
      },
      { head: true }
    );

    const dreamedPrompts: string[] = [];
    const adapter = createMarkdownDreamingAdapter({
      db,
      paths,
      bots,
      projects,
      settings: {
        getUserSettings: () =>
          Promise.resolve({
            ...USER_SETTINGS_DEFAULTS,
            defaultModel: DEFAULT_MODEL,
          }),
      },
      store,
      runner: {
        runDreaming: (input) => {
          dreamedPrompts.push(input.prompt);
          return Promise.resolve({
            sessionId: "d-fork",
            status: "done",
            text: "fork note",
            usage: null,
          });
        },
      },
      now: () => clockMs,
    });
    memoryLifecycleEvent = (event) => adapter.onLifecycleEvent(event);

    await store.saveSession({
      id: "s-fork",
      title: "Fork",
      metadata: {},
      kind: "main",
      forkedFromSessionId: "s-parent",
      activeHeadId: "f-last",
    });
    await expect(
      createMemorySnapshotFreezer(db, {
        now: () => clockMs,
      }).getDreamedWatermark("s-fork")
    ).resolves.toBe(5);

    await adapter.triggerDreaming({
      scope: "bot",
      scopeId: DEFAULT_BOT_ID,
      trigger: "manual",
    });
    expect(dreamedPrompts).toHaveLength(1);

    await store.saveTurn(
      {
        id: "f3",
        sessionId: "s-fork",
        type: "user",
        parentId: "f-last",
        createdAt: new Date(clockMs),
        content: textTurn("f3", "user", "post-fork-only ".repeat(30)),
      },
      { head: true }
    );
    await adapter.triggerDreaming({
      scope: "bot",
      scopeId: DEFAULT_BOT_ID,
      trigger: "manual",
    });
    expect(dreamedPrompts[1]).toContain("post-fork-only");
    expect(dreamedPrompts[1]).not.toContain("inherited reply");
  });

  test("gives a multi-Project manual pass every advertised scope", async () => {
    await seedMainSession({
      sessionId: "s-project-a",
      projectId: "proj-a",
      turns: [{ id: "a1", type: "user", text: "a".repeat(250) }],
    });
    await seedMainSession({
      sessionId: "s-project-b",
      projectId: "proj-b",
      turns: [{ id: "b1", type: "user", text: "b".repeat(250) }],
    });
    let seenScopes: readonly MemoryScopeRef[] | undefined;

    const adapter = createMarkdownDreamingAdapter({
      db,
      paths,
      bots,
      projects,
      settings: {
        getUserSettings: () =>
          Promise.resolve({
            ...USER_SETTINGS_DEFAULTS,
            defaultModel: DEFAULT_MODEL,
          }),
      },
      store,
      runner: {
        runDreaming: (input) => {
          seenScopes = input.memoryScopes;
          return Promise.resolve({
            sessionId: "d-batch",
            status: "done",
            text: "",
            usage: null,
          });
        },
      },
      now: () => clockMs,
    });

    await adapter.triggerDreaming({ scope: "operator", trigger: "manual" });

    expect(
      seenScopes?.map((ref) => `${ref.scope}:${ref.scopeId}`)
    ).toStrictEqual(
      expect.arrayContaining([
        "operator:operator",
        `bot:${DEFAULT_BOT_ID}`,
        "project:proj-a",
        "project:proj-b",
      ])
    );
    await adapter.writeScopeFile(
      { scope: "project", scopeId: "proj-a" },
      "alpha.md",
      "alpha"
    );
    await adapter.writeScopeFile(
      { scope: "project", scopeId: "proj-b" },
      "beta.md",
      "beta"
    );

    const extension = await adapter.mountSession({
      sessionId: "s-dream-host",
      botId: DEFAULT_BOT_ID,
      kind: "main",
      mode: "write",
      caller: "dream",
      prefixDigest: "digest",
      enabled: true,
      memoryScopes: seenScopes ?? [],
    });
    if (extension === null) {
      throw new Error("Expected the Memory extension");
    }
    const tools = new Map<
      string,
      { execute: (input: Record<string, unknown>) => Promise<unknown> }
    >();
    await extension.init({
      tool: (name: string, value: unknown) => {
        tools.set(
          name,
          value as {
            execute: (input: Record<string, unknown>) => Promise<unknown>;
          }
        );
      },
      instructionsSection: () => {},
      instructionsDigest: () => "test-digest",
      on: () => {},
    } as never);
    const list = tools.get("memory-list");
    if (list === undefined) {
      throw new Error("Expected memory-list");
    }
    await expect(list.execute({})).resolves.toMatchObject({
      code: "ok",
      output: {
        files: expect.arrayContaining([
          {
            scope: "project",
            scopeId: "proj-a",
            path: "alpha.md",
            kind: "note",
            bytes: 5,
          },
          {
            scope: "project",
            scopeId: "proj-b",
            path: "beta.md",
            kind: "note",
            bytes: 4,
          },
        ]),
      },
    });
    await expect(list.execute({ scope: "project" })).resolves.toMatchObject({
      code: "error",
      message: expect.stringContaining("Pass scopeId"),
    });

    const read = tools.get("memory-read");
    if (read === undefined) {
      throw new Error("Expected memory-read");
    }
    await expect(
      read.execute({
        scope: "project",
        scopeId: "proj-a",
        path: "alpha.md",
      })
    ).resolves.toMatchObject({ code: "ok", output: "alpha" });
  });

  test("recalls another Bot's project session and rejects foreign Projects", async () => {
    await seedMainSession({
      sessionId: "s-project-sibling",
      botId: "bot-sibling",
      projectId: "proj-home",
      turns: [
        {
          id: "home-1",
          type: "user",
          text: "The shared architecture decision is architecture-alder-914.",
        },
      ],
    });
    await seedMainSession({
      sessionId: "s-foreign",
      botId: "bot-foreign",
      projectId: "proj-foreign",
      turns: [
        {
          id: "x1",
          type: "user",
          text: "The foreign project secret is foreign-secret-819.",
        },
      ],
    });
    const adapter = createMarkdownDreamingAdapter({
      db,
      paths,
      bots,
      projects,
      settings: {
        getUserSettings: () =>
          Promise.resolve({
            ...USER_SETTINGS_DEFAULTS,
            defaultModel: DEFAULT_MODEL,
          }),
      },
      store,
      runner: { runDreaming: () => Promise.resolve(null as never) },
    });
    const extension = await adapter.mountSession({
      sessionId: "s-asker",
      botId: DEFAULT_BOT_ID,
      projectId: "proj-home",
      kind: "main",
      mode: "read",
      caller: "main",
      prefixDigest: "digest",
      enabled: true,
    });
    if (extension === null) {
      throw new Error("Expected the Memory extension");
    }
    const tools = new Map<
      string,
      { execute: (input: Record<string, unknown>) => Promise<unknown> }
    >();
    await extension.init({
      tool: (name: string, value: unknown) => {
        tools.set(
          name,
          value as {
            execute: (input: Record<string, unknown>) => Promise<unknown>;
          }
        );
      },
      instructionsSection: () => {},
      instructionsDigest: () => "test-digest",
      on: () => {},
    } as never);

    const search = tools.get("search-transcripts");
    if (search === undefined) {
      throw new Error("Expected search-transcripts");
    }
    await expect(
      search.execute({
        query: "architecture-alder-914",
        scope: "project",
        limit: 10,
      })
    ).resolves.toMatchObject({
      code: "ok",
      output: {
        total: 1,
        hits: [{ sessionId: "s-project-sibling" }],
      },
    });
    await expect(
      search.execute({
        query: "foreign-secret-819",
        scope: "project",
        limit: 10,
      })
    ).resolves.toMatchObject({ code: "ok", output: { total: 0, hits: [] } });
    await expect(
      search.execute({
        query: "foreign-secret-819",
        scope: "project",
        projectId: "proj-foreign",
        limit: 10,
      })
    ).resolves.toMatchObject({ code: "ok", output: { total: 0, hits: [] } });

    const read = tools.get("read-transcript");
    if (read === undefined) {
      throw new Error("Expected read-transcript");
    }
    await expect(
      read.execute({
        sessionId: "s-project-sibling",
        offset: 0,
        limit: 5,
      })
    ).resolves.toMatchObject({
      code: "ok",
      output: {
        title: "s-project-sibling",
        turns: [
          { text: expect.stringContaining("architecture-alder-914") as string },
        ],
      },
    });
    await expect(
      read.execute({
        sessionId: "s-foreign",
        offset: 0,
        limit: 5,
      })
    ).resolves.toMatchObject({ code: "error" });
  });

  test("closes Dreaming runs left running when a process starts again", async () => {
    const repo = createDreamRunRepository(db);
    await repo.create({
      scope: "operator",
      scopeId: "operator",
      trigger: "idle",
      sessionIds: [],
      startedAt: new Date(clockMs),
    });
    const adapter = createMarkdownDreamingAdapter({
      db,
      paths,
      bots,
      projects,
      settings: {
        getUserSettings: () =>
          Promise.resolve({
            ...USER_SETTINGS_DEFAULTS,
            defaultModel: DEFAULT_MODEL,
          }),
      },
      store,
      runner: {
        runDreaming: () =>
          Promise.resolve({
            sessionId: "unused",
            status: "done",
            text: "",
            usage: null,
          }),
      },
    });

    adapter.start();
    await adapter.stop();

    await expect(adapter.listDreamingRuns()).resolves.toMatchObject([
      { status: "failed", error: expect.stringContaining("interrupted") },
    ]);
  });

  test("reserves the scopes before an awaited model resolution", async () => {
    await seedMainSession({
      sessionId: "s-race",
      turns: [{ id: "r1", type: "user", text: "r".repeat(250) }],
    });
    let releaseModel!: () => void;
    const modelGate = new Promise<void>((resolve) => {
      releaseModel = resolve;
    });
    let reachedModel!: () => void;
    const firstModelResolution = new Promise<void>((resolve) => {
      reachedModel = resolve;
    });
    let waitingForModel = false;
    const adapter = createMarkdownDreamingAdapter({
      db,
      paths,
      bots,
      projects,
      settings: {
        getUserSettings: async () => {
          if (!waitingForModel) {
            waitingForModel = true;
            reachedModel();
            await modelGate;
          }
          return {
            ...USER_SETTINGS_DEFAULTS,
            defaultModel: DEFAULT_MODEL,
          };
        },
      },
      store,
      runner: {
        runDreaming: () =>
          Promise.resolve({
            sessionId: "d-race",
            status: "done",
            text: "",
            usage: null,
          }),
      },
    });

    const first = adapter.triggerDreaming({
      scope: "bot",
      scopeId: DEFAULT_BOT_ID,
      trigger: "manual",
    });
    await firstModelResolution;

    await expect(
      adapter.triggerDreaming({
        scope: "bot",
        scopeId: DEFAULT_BOT_ID,
        trigger: "manual",
      })
    ).rejects.toBeInstanceOf(MemoryDreamBusyError);

    releaseModel();
    await expect(first).resolves.toMatchObject({ status: "done" });
  });
});
