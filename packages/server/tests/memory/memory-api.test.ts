import { mkdirSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider } from "@workspace/agent/testing";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { AppRouterClient } from "../../src/routers/index";
import { createTestServer } from "../helpers";
import type { TestServer } from "../helpers";

let server: TestServer;
let client: AppRouterClient;
let fakeProvider: FakeProvider;
let projectId: string;

const TEST_MODEL = { providerId: "test-provider", modelId: "test-model" };

describe("memory oRPC router", () => {
  beforeAll(async () => {
    fakeProvider = await startFakeProvider({
      scenario: {
        name: "memory-api",
        rules: [{ when: { stream: true }, answer: "Dreamed cleanly." }],
      },
    });
    server = await createTestServer("aify-memory-api-");
    ({ client } = server);

    await client.setting.update({
      providers: [
        {
          id: TEST_MODEL.providerId,
          name: "Test",
          protocol: "openai-chat",
          baseURL: fakeProvider.baseURL,
          apiKey: "test",
          active: true,
          models: [{ id: TEST_MODEL.modelId, name: "Test", active: true }],
        },
      ],
      defaultModel: TEST_MODEL,
    });

    const projectDir = path.join(server.dir, "project-one");
    mkdirSync(projectDir, { recursive: true });
    const project = await client.project.create({
      name: "Project One",
      primaryDir: projectDir,
      additionalDirs: [],
    });
    if (!project) {
      throw new Error("Expected created project");
    }
    projectId = project.id;
  });

  afterAll(async () => {
    try {
      await server.close();
    } finally {
      await fakeProvider.close();
    }
  });

  test("writes, reads, lists, and deletes Markdown files across operator, bot, and project scopes including PINNED.md", async () => {
    await client.memory.writeFile({
      scope: "operator",
      path: "PINNED.md",
      content: "# Pinned\nAlways reply concisely.\n",
    });
    await client.memory.writeFile({
      scope: "bot",
      scopeId: DEFAULT_BOT_ID,
      path: "notes/domain.md",
      content: "Bot note\n",
    });
    await client.memory.writeFile({
      scope: "project",
      scopeId: projectId,
      path: "MEMORY.md",
      content: "# Project Memory\n- Use pnpm\n",
    });

    const operatorState = await client.memory.state({ scope: "operator" });
    const pinnedBody = await client.memory.readFile({
      scope: "operator",
      path: "PINNED.md",
    });
    const removed = await client.memory.deleteFile({
      scope: "bot",
      scopeId: DEFAULT_BOT_ID,
      path: "notes/domain.md",
    });

    expect(operatorState.files.map((file) => file.path)).toStrictEqual([
      "PINNED.md",
    ]);
    expect(pinnedBody.content).toContain("Always reply concisely.");
    expect(removed).toStrictEqual({ path: "notes/domain.md", removed: true });
  });

  test("moves notes across scopes and exports Markdown including project scopes", async () => {
    await client.memory.writeFile({
      scope: "bot",
      scopeId: DEFAULT_BOT_ID,
      path: "shared/guideline.md",
      content: "# Shared\nCheck invariants.\n",
    });

    const moved = await client.memory.moveFile({
      fromScope: "bot",
      fromScopeId: DEFAULT_BOT_ID,
      fromPath: "shared/guideline.md",
      toScope: "project",
      toScopeId: projectId,
      toPath: "conventions/guideline.md",
    });
    const destBody = await client.memory.readFile({
      scope: "project",
      scopeId: projectId,
      path: "conventions/guideline.md",
    });
    const allMarkdown = await client.memory.exportMarkdown({});

    expect(moved.toScope).toBe("project");
    expect(destBody.content).toContain("Check invariants.");
    expect(allMarkdown.markdown).toContain(`# Scope: project (${projectId})`);
    expect(allMarkdown.markdown).toContain("# Pinned");
    await expect(
      client.memory.readFile({
        scope: "bot",
        scopeId: DEFAULT_BOT_ID,
        path: "shared/guideline.md",
      })
    ).rejects.toMatchObject({ code: "MEMORY_FILE_NOT_FOUND" });
  });

  test("refuses to overwrite an existing file through move or create-only write", async () => {
    await client.memory.writeFile({
      scope: "operator",
      path: "collision.md",
      content: "existing",
    });
    await client.memory.writeFile({
      scope: "bot",
      scopeId: DEFAULT_BOT_ID,
      path: "collision.md",
      content: "source",
    });

    await expect(
      client.memory.moveFile({
        fromScope: "bot",
        fromScopeId: DEFAULT_BOT_ID,
        fromPath: "collision.md",
        toScope: "operator",
        toPath: "collision.md",
      })
    ).rejects.toMatchObject({ code: "MEMORY_FILE_EXISTS" });
    await expect(
      client.memory.writeFile({
        scope: "operator",
        path: "collision.md",
        content: "",
        createOnly: true,
      })
    ).rejects.toMatchObject({ code: "MEMORY_FILE_EXISTS" });

    await expect(
      client.memory.readFile({ scope: "operator", path: "collision.md" })
    ).resolves.toMatchObject({ content: "existing" });
  });

  test("runs manual Dreaming and lists Dreaming history", async () => {
    const result = await client.memory.dream({
      scope: "bot",
      scopeId: DEFAULT_BOT_ID,
    });
    const listed = await client.memory.listRuns({
      scope: "bot",
      scopeId: DEFAULT_BOT_ID,
      limit: 5,
    });

    expect(result.run?.status).toBe("done");
    expect(result.run?.trigger).toBe("manual");
    expect(
      listed.runs.some((entry) => entry.id === result.run?.id)
    ).toBeTruthy();
  });

  test("maps a manual Dreaming run with no model to MODEL_NOT_FOUND", async () => {
    const empty = await createTestServer("aify-memory-no-model-");
    try {
      await expect(
        empty.client.memory.dream({ scope: "operator" })
      ).rejects.toMatchObject({
        code: "MODEL_NOT_FOUND",
        data: { providerId: "", modelId: "" },
      });
    } finally {
      await empty.close();
    }
  });

  test("maps a concurrent manual Dreaming run on one scope to MEMORY_DREAM_BUSY", async () => {
    const slow = await startFakeProvider({
      scenario: {
        name: "memory-busy",
        rules: [
          {
            when: { stream: true },
            answer: "Slow dream.",
            slow: { firstChunkMs: 800, chunkMs: 50 },
          },
        ],
      },
    });
    const busyServer = await createTestServer("aify-memory-busy-");
    try {
      await busyServer.client.setting.update({
        providers: [
          {
            id: "busy-provider",
            name: "Busy",
            protocol: "openai-chat",
            baseURL: slow.baseURL,
            apiKey: "test",
            active: true,
            models: [{ id: "busy-model", name: "Busy", active: true }],
          },
        ],
        defaultModel: { providerId: "busy-provider", modelId: "busy-model" },
      });

      const first = busyServer.client.memory.dream({ scope: "operator" });
      const firstSettled = first.then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error })
      );
      const deadline = Date.now() + 5000;
      while (slow.requests.length === 0 && Date.now() < deadline) {
        await delay(10);
      }
      await expect(
        busyServer.client.memory.dream({ scope: "operator" })
      ).rejects.toMatchObject({
        code: "MEMORY_DREAM_BUSY",
        data: { scope: "operator", scopeId: "operator" },
      });
      const settled = await firstSettled;
      expect(
        settled.ok ? settled.value.run?.status : String(settled.error)
      ).toBe("done");
    } finally {
      await busyServer.close();
      await slow.close();
    }
  });

  test("maps invalid paths, missing files, and missing scopes to typed API errors", async () => {
    await expect(
      client.memory.state({ scope: "bot", scopeId: "missing-bot" })
    ).rejects.toMatchObject({ code: "BOT_NOT_FOUND" });

    await expect(
      client.memory.state({ scope: "project", scopeId: "missing-project" })
    ).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });

    await expect(
      client.memory.readFile({ scope: "operator", path: "does-not-exist.md" })
    ).rejects.toMatchObject({ code: "MEMORY_FILE_NOT_FOUND" });

    await expect(
      client.memory.writeFile({
        scope: "operator",
        path: "../escape.md",
        content: "nope",
      })
    ).rejects.toMatchObject({ code: "MEMORY_FILE_INVALID" });
  });
});
