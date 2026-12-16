import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { MemoryDreamOutcome, RunDreamingInput } from "@workspace/agent";
import type { AgentToolSet, AgentTurn } from "@workspace/agent-client";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { closeDb, createDb, migrateDb } from "@workspace/db";
import type { ModelRef } from "@workspace/shared/model";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createDataPaths } from "../../src/config";
import { PinnedMemoryProtectedError } from "../../src/memory/adapter";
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
    store = new SQLiteStore(db);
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

  test("triggers non-blocking pre_compact Dreaming and initializes fork watermark past inherited turns", async () => {
    await seedMainSession({
      sessionId: "s-compact",
      turns: [{ id: "c1", type: "user", text: "k".repeat(250) }],
    });
    await seedMainSession({
      sessionId: "s-fork",
      turns: [
        { id: "f1", type: "user", text: "inherited ".repeat(40) },
        { id: "f2", type: "assistant", text: "inherited reply ".repeat(40) },
      ],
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

    await adapter.onLifecycleEvent({
      type: "session.forked",
      sessionId: "s-fork",
      parentSessionId: "s-parent",
      forkTurnSeq: 2,
    });
    await adapter.onLifecycleEvent({
      type: "session.pre_compact",
      sessionId: "s-compact",
      botId: DEFAULT_BOT_ID,
    });
    await adapter.stop();

    const runs = await adapter.listRuns();
    expect(runs[0]?.trigger).toBe("pre_compact");
    expect(runs[0]?.status).toBe("done");
    expect(dreamedPrompts[0]).toContain("s-compact");

    // Append a post-fork turn and check idle run sees only the new turn.
    await store.saveTurn(
      {
        id: "f3",
        sessionId: "s-fork",
        type: "user",
        parentId: "f2",
        createdAt: new Date(clockMs),
        content: textTurn("f3", "user", "post-fork-only ".repeat(30)),
      },
      { head: true }
    );
    await adapter.onLifecycleEvent({
      type: "session.idle",
      sessionId: "s-fork",
    });
    expect(dreamedPrompts[1]).toContain("post-fork-only");
    expect(dreamedPrompts[1]).not.toContain("inherited reply");
  });
});
