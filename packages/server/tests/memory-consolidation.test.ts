import type { MemoryConsolidationOutcome } from "@workspace/agent";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { session_table } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import type { ApiError } from "../src/errors";
import { createConsolidationRepository } from "../src/memory/consolidation.repository";
import {
  createMemoryConsolidationService,
  MANIFEST_LIMIT,
} from "../src/memory/consolidation.service";
import { getMemoryStore } from "../src/memory/memory-store";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

let server: TestServer;

const outcome = (text: string): MemoryConsolidationOutcome => ({
  sessionId: "hidden",
  status: "done",
  text,
  usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
});

const waitFor = async <T>(
  read: () => Promise<T | undefined>,
  fail: string
): Promise<T> => {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) {
      return value;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
  throw new Error(fail);
};

const serviceWith = (
  runner: Parameters<typeof createMemoryConsolidationService>[0]["runner"]
) =>
  createMemoryConsolidationService({
    bots: server.runtime.botRepo,
    settings: server.runtime.settingsService,
    store: server.runtime.store,
    paths: server.runtime.paths,
    runner,
    repo: createConsolidationRepository(server.db),
  });

describe("Memory Consolidation", () => {
  beforeEach(async () => {
    server = await createTestServer("aify-memory-consolidation-");
    await server.runtime.botService.ensureDefaultBot();
    await server.client.setting.update({
      defaultModel: { providerId: "test-provider", modelId: "test-model" },
      providers: [
        {
          id: "test-provider",
          name: "Test",
          protocol: "openai-chat",
          baseURL: "http://127.0.0.1:1/v1",
          apiKey: "test",
          active: true,
          models: [{ id: "test-model", name: "Test", active: true }],
        },
      ],
    });
  });

  afterEach(async () => {
    await server.close();
  });

  /** Seed one successful pass so the next one has a watermark to read from. */
  const seedDonePass = async (watermarkAfter: number): Promise<void> => {
    const repo = createConsolidationRepository(server.db);
    const run = await repo.start({
      botId: DEFAULT_BOT_ID,
      trigger: "manual",
      watermarkBefore: null,
      startedAt: watermarkAfter - 1000,
    });
    await repo.finish(run.id, {
      status: "done",
      watermarkAfter,
      changedFiles: [],
      summary: null,
      usage: null,
      error: null,
      finishedAt: watermarkAfter,
    });
  };

  /** Write one main Session whose Last Activity is an exact instant. */
  const saveSessionAt = async (
    id: string,
    title: string,
    at: number
  ): Promise<void> => {
    await server.runtime.store.saveSession({
      id,
      title,
      botId: DEFAULT_BOT_ID,
      kind: "main",
    });
    await server.db
      .update(session_table)
      .set({ updatedAt: new Date(at) })
      .where(eq(session_table.id, id));
  };

  describe("a Memory Consolidation pass", () => {
    test("reads only Sessions with activity after the previous watermark", async () => {
      const watermark = Date.now() - 60_000;
      await seedDonePass(watermark);
      await saveSessionAt("old-session", "Old talk", watermark - 10_000);
      // Exactly at the watermark: an earlier pass already read it.
      await saveSessionAt("edge-session", "Edge talk", watermark);
      await saveSessionAt("new-session", "New talk", watermark + 1);
      const prompts: string[] = [];
      const service = serviceWith({
        consolidateMemory: (input) => {
          prompts.push(input.prompt);
          return Promise.resolve(outcome("done"));
        },
      });

      const start = await service.trigger(DEFAULT_BOT_ID);
      await waitFor(async () => {
        const latest = await service.latest(DEFAULT_BOT_ID);
        return latest?.status === "done" ? latest : undefined;
      }, "the pass never finished");

      expect(start.watermarkBefore).toBe(watermark);
      expect(prompts[0]).toContain("New talk");
      expect(prompts[0]).not.toContain("Old talk");
      expect(prompts[0]).not.toContain("Edge talk");
    });

    test("leaves sessions beyond the manifest for the next pass", async () => {
      const base = Date.now() - 1_000_000;
      for (let index = 0; index < MANIFEST_LIMIT + 5; index += 1) {
        await saveSessionAt(
          `many-${index}`,
          `Talk ${index}`,
          base + index * 1000
        );
      }
      const prompts: string[] = [];
      const service = serviceWith({
        consolidateMemory: (input) => {
          prompts.push(input.prompt);
          return Promise.resolve(outcome("done"));
        },
      });

      await service.trigger(DEFAULT_BOT_ID);
      const first = await waitFor(async () => {
        const latest = await service.latest(DEFAULT_BOT_ID);
        return latest?.status === "done" ? latest : undefined;
      }, "the first pass never finished");

      await service.trigger(DEFAULT_BOT_ID);
      await waitFor(
        () => Promise.resolve(prompts.length === 2 ? prompts[1] : undefined),
        "the second pass never ran"
      );

      // The watermark stops at the last Session the manifest held, so the five
      // that did not fit are read next time instead of being skipped forever.
      expect({
        firstWatermark: first.watermarkAfter,
        firstHasLast: prompts[0]?.includes(`"Talk ${MANIFEST_LIMIT - 1}"`),
        firstHasBeyond: prompts[0]?.includes(`"Talk ${MANIFEST_LIMIT}"`),
        secondHasNext: prompts[1]?.includes(`"Talk ${MANIFEST_LIMIT}"`),
        secondHasOld: prompts[1]?.includes('"Talk 0"'),
      }).toStrictEqual({
        firstWatermark: base + (MANIFEST_LIMIT - 1) * 1000,
        firstHasLast: true,
        firstHasBeyond: false,
        secondHasNext: true,
        secondHasOld: false,
      });
    });

    test("a failed pass leaves the seeded watermark for the next pass", async () => {
      const watermark = Date.now() - 60_000;
      await seedDonePass(watermark);
      let attempt = 0;
      const service = serviceWith({
        consolidateMemory: () => {
          attempt += 1;
          return attempt === 1
            ? Promise.reject(new Error("provider down"))
            : Promise.resolve(outcome("recovered"));
        },
      });

      const first = await service.trigger(DEFAULT_BOT_ID);
      const failed = await waitFor(async () => {
        const latest = await service.latest(DEFAULT_BOT_ID);
        return latest?.status === "failed" ? latest : undefined;
      }, "the pass never failed");

      const second = await service.trigger(DEFAULT_BOT_ID);
      await waitFor(async () => {
        const latest = await service.latest(DEFAULT_BOT_ID);
        return latest?.status === "done" ? latest : undefined;
      }, "the second pass never finished");

      expect(first.watermarkBefore).toBe(watermark);
      expect(failed.watermarkAfter).toBeNull();
      expect(second.watermarkBefore).toBe(watermark);
    });

    test("runs off the session list and advances the watermark", async () => {
      const written = "preferences";
      const service = serviceWith({
        consolidateMemory: async (input) => {
          const store = getMemoryStore({
            botId: input.botId,
            dir: server.runtime.paths.getBotMemoryDir(input.botId),
          });
          await store.write({ path: "preferences.md", content: written });
          return outcome("Added a preference.");
        },
      });

      const start = await service.trigger(DEFAULT_BOT_ID);
      const done = await waitFor(async () => {
        const latest = await service.latest(DEFAULT_BOT_ID);
        return latest?.status === "done" ? latest : undefined;
      }, "the pass never finished");

      expect(start.status).toBe("running");
      expect(done.summary).toBe("Added a preference.");
      expect(done.changedFiles).toStrictEqual(["preferences.md"]);
      expect(done.watermarkAfter).not.toBeNull();
      expect(done.usage?.totalTokens).toBe(15);
    });

    test("a failed pass keeps the old watermark and records the reason", async () => {
      const service = serviceWith({
        consolidateMemory: () => Promise.reject(new Error("provider down")),
      });

      await service.trigger(DEFAULT_BOT_ID);
      const failed = await waitFor(async () => {
        const latest = await service.latest(DEFAULT_BOT_ID);
        return latest?.status === "failed" ? latest : undefined;
      }, "the pass never failed");

      expect(failed.watermarkAfter).toBeNull();
      expect(failed.watermarkBefore).toBeNull();
      expect(failed.error).toContain("provider down");
    });

    test("refuses a second pass on the same Bot", async () => {
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const service = serviceWith({
        consolidateMemory: async () => {
          await held;
          return outcome("done");
        },
      });

      await service.trigger(DEFAULT_BOT_ID);

      await expect(service.trigger(DEFAULT_BOT_ID)).rejects.toMatchObject({
        code: "MEMORY_CONSOLIDATION_BUSY",
      } satisfies Partial<ApiError>);

      release();
      await waitFor(async () => {
        const latest = await service.latest(DEFAULT_BOT_ID);
        return latest?.status === "done" ? latest : undefined;
      }, "the first pass never finished");
    });

    test("refuses to start while a main session runs", async () => {
      await server.runtime.store.saveSession({
        id: "running-session",
        title: "Running",
        botId: DEFAULT_BOT_ID,
      });
      await server.db
        .update(session_table)
        .set({ status: "running" })
        .where(eq(session_table.id, "running-session"));

      const service = serviceWith({
        consolidateMemory: () => Promise.resolve(outcome("done")),
      });

      await expect(service.trigger(DEFAULT_BOT_ID)).rejects.toMatchObject({
        code: "MEMORY_CONSOLIDATION_BUSY",
        data: { reason: "session-running" },
      });
    });

    test("refuses to start while a Side Session of the Bot runs", async () => {
      await server.runtime.store.saveSession({
        id: "running-side",
        title: "Side",
        botId: DEFAULT_BOT_ID,
        kind: "side",
      });
      await server.db
        .update(session_table)
        .set({ status: "running" })
        .where(eq(session_table.id, "running-side"));

      const service = serviceWith({
        consolidateMemory: () => Promise.resolve(outcome("done")),
      });

      await expect(service.trigger(DEFAULT_BOT_ID)).rejects.toMatchObject({
        code: "MEMORY_CONSOLIDATION_BUSY",
        data: { reason: "session-running" },
      });
    });

    test("cancel on shutdown records a failure", async () => {
      const service = serviceWith({
        consolidateMemory: async (input) => {
          if (input.signal?.aborted !== true) {
            await new Promise<void>((resolve) => {
              input.signal?.addEventListener("abort", () => resolve(), {
                once: true,
              });
            });
          }
          return {
            sessionId: "hidden",
            status: "canceled",
            text: "",
            usage: null,
            error: "canceled",
          };
        },
      });

      await service.trigger(DEFAULT_BOT_ID);
      await service.stop();

      const latest = await service.latest(DEFAULT_BOT_ID);
      expect(latest?.status).toBe("failed");
    });
  });
});
