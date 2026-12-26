import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { AgentSession, createSessionAgent } from "@workspace/agent";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import type { MemoryScopeRef } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider } from "@workspace/agent/testing";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { ScopedMemoryStore } from "../src/memory/markdown-dreaming/scoped-memory-store";
import type { AppRouterClient } from "../src/routers/index";
import type { SQLiteStore } from "../src/storage/sqlite-store";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

let server: TestServer;
let fakeProvider: FakeProvider;
let client: AppRouterClient;
let store: SQLiteStore;
let projectDir: string;
let projectId: string;

const TEST_MODEL = { providerId: "test-provider", modelId: "test-model" };

describe("bot session integration", () => {
  beforeAll(async () => {
    fakeProvider = await startFakeProvider({
      scenario: {
        name: "bot-session",
        rules: Array.from({ length: 8 }, () => ({ answer: "ok" })),
      },
    });
    server = await createTestServer("aify-bot-session-");
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
    ({ store } = server.runtime);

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
    });

    projectDir = path.join(server.dir, "sample-project");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(path.join(projectDir, "AGENTS.md"), "Project rules");
    mkdirSync(path.join(projectDir, ".agents", "skills", "proj-skill"), {
      recursive: true,
    });
    writeFileSync(
      path.join(projectDir, ".agents", "skills", "proj-skill", "SKILL.md"),
      "---\nname: proj-skill\ndescription: project skill\n---\nbody\n"
    );

    const createdProject = await client.project.create({
      name: "Sample Project",
      primaryDir: projectDir,
      additionalDirs: [],
    });
    if (!createdProject) {
      throw new Error("Expected created project");
    }
    projectId = createdProject.id;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    try {
      await server.close();
    } finally {
      await fakeProvider.close();
    }
  });

  test("resolves unattached session directories to Bot Workspace and attaches Bot Workspace with Project", async () => {
    const { bot } = await client.bot.create({ name: "Dir Bot" });
    await store.saveSession({
      id: "dir-unattached",
      botId: bot.id,
      title: "Unattached",
      metadata: {},
    });
    await store.saveSession({
      id: "dir-attached",
      botId: bot.id,
      projectId,
      title: "Attached",
      metadata: {},
    });

    const unattached = await server.runtime.resolveSessionDirectories({
      botId: bot.id,
    });
    const unattachedWs =
      await server.runtime.resolveSessionWorkspace("dir-unattached");
    const attached = await server.runtime.resolveSessionDirectories({
      botId: bot.id,
      projectId,
    });
    const attachedWs =
      await server.runtime.resolveSessionWorkspace("dir-attached");

    expect(unattached.hasProject).toBeFalsy();
    expect(unattachedWs.primaryDir).toBe(bot.workspaceDir);
    expect(attached.hasProject).toBeTruthy();
    expect(attachedWs.primaryDir).toBe(projectDir);
    expect(attachedWs.roots).toContain(bot.workspaceDir);
  });

  test("createSession seeds Bot defaults on insert and listSessions filters by botId", async () => {
    const { bot } = await client.bot.create({
      name: "Seeded Bot",
      defaultProjectId: projectId,
      defaultApprovalPolicy: "readonly",
    });

    await client.session.createSession({
      sessionId: "seeded-s1",
      botId: bot.id,
      model: TEST_MODEL,
      turns: [
        {
          id: "t1",
          type: "user",
          createdAt: Date.now(),
          status: "done",
          content: [
            {
              id: "st1",
              type: "user",
              createdAt: Date.now(),
              status: "done",
              content: [{ type: "text", text: "hi", createdAt: Date.now() }],
            },
          ],
        },
      ],
    });

    const { session } = await client.session.getSession({
      sessionId: "seeded-s1",
    });
    const filtered = await client.session.listSessions({
      botId: bot.id,
      direction: "desc",
    });
    const defaultOnly = await client.session.listSessions({
      botId: DEFAULT_BOT_ID,
      direction: "desc",
    });

    expect(session?.botId).toBe(bot.id);
    expect(session?.projectId).toBe(projectId);
    expect(session?.approvalPolicy).toBe("readonly");
    expect(filtered.sessions.map((row) => row.id)).toContain("seeded-s1");
    expect(defaultOnly.sessions.map((row) => row.id)).not.toContain(
      "seeded-s1"
    );
  });

  test("createSession rejects unknown botId with BOT_NOT_FOUND", async () => {
    await expect(
      client.session.createSession({
        sessionId: "missing-bot-s1",
        botId: "no-such-bot",
        model: TEST_MODEL,
        turns: [
          {
            id: "t2",
            type: "user",
            createdAt: Date.now(),
            status: "done",
            content: [
              {
                id: "st2",
                type: "user",
                createdAt: Date.now(),
                status: "done",
                content: [{ type: "text", text: "hi", createdAt: Date.now() }],
              },
            ],
          },
        ],
      })
    ).rejects.toMatchObject({ code: "BOT_NOT_FOUND" });
  });

  test("listSessionResources respects Bot skills and context isolation", async () => {
    const globalSkillDir = path.join(
      server.dir,
      ".agents",
      "skills",
      "global-sample"
    );
    mkdirSync(globalSkillDir, { recursive: true });
    writeFileSync(
      path.join(globalSkillDir, "SKILL.md"),
      "---\nname: global-sample\ndescription: global sample\n---\nbody\n"
    );
    mkdirSync(path.join(server.dir, ".agents"), { recursive: true });
    writeFileSync(
      path.join(server.dir, ".agents", "AGENTS.md"),
      "Global agents"
    );

    const { bot } = await client.bot.create({
      name: "Isolated Res Bot",
      includeGlobalContext: false,
      skills: { globalMode: "none", globalNames: [] },
    });
    mkdirSync(path.join(bot.skillsDir, "bot-only"), { recursive: true });
    writeFileSync(
      path.join(bot.skillsDir, "bot-only", "SKILL.md"),
      "---\nname: bot-only\ndescription: bot skill\n---\nbody\n"
    );
    writeFileSync(path.join(bot.homeDir, "AGENTS.md"), "Bot agents");

    const resources = await client.session.listSessionResources({
      sessionId: "draft-res",
      botId: bot.id,
    });

    expect(resources.skills.map((skill) => skill.name)).toStrictEqual([
      "bot-only",
      "artifact-html",
    ]);
    expect(resources.context.map((file) => file.content)).toStrictEqual([
      "Bot agents",
    ]);
  });

  test("resolveSessionHost applies Bot instructions, disabled tool groups, isolated HOME, and env", async () => {
    const { bot } = await client.bot.create({
      name: "Assembly Bot",
      instructions: "Follow Bot rules strictly.",
      toolGroups: {
        files: true,
        shell: false,
        web: false,
        jobs: false,
        timers: false,
        subagent: false,
      },
      sandbox: { adapter: "host", isolateHome: true },
      env: { BOT_SECRET: "xyz" },
    });

    const host = await server.runtime.resolveSessionHost({
      sessionId: "assembly-s1",
      botId: bot.id,
      model: TEST_MODEL,
    });
    const agent = await createSessionAgent({
      ...host,
      sessionId: "assembly-s1",
      store,
      session: new AgentSession({ turns: [] }),
      model: host.model ?? { ref: TEST_MODEL },
      approvalPolicy: "edit",
    });

    let envOut = "";
    await agent.context.sandbox.exec('printf "%s|%s" "$BOT_SECRET" "$HOME"', {
      onData: (channel, chunk) => {
        if (channel === "stdout") {
          envOut += chunk.toString("utf-8");
        }
      },
    });

    expect(agent.instructions).toContain("Follow Bot rules strictly.");
    expect("bash" in agent.tools).toBeFalsy();
    expect("task" in agent.tools).toBeFalsy();
    expect(agent.context.sandbox.describe().cwd).toBe(bot.workspaceDir);
    expect(envOut).toBe(`xyz|${path.join(bot.homeDir, "home")}`);
  });

  test("resolveSessionHost mounts no MCP, skill, or context extension for compaction", async () => {
    const turnHost = await server.runtime.resolveSessionHost({
      sessionId: "assembly-turn-s1",
      model: TEST_MODEL,
      purpose: "turn",
    });
    const compactionHost = await server.runtime.resolveSessionHost({
      sessionId: "assembly-compaction-s1",
      model: TEST_MODEL,
      purpose: "compaction",
    });

    expect(turnHost.extensions?.map((extension) => extension.id)).toStrictEqual(
      [
        "mcp",
        "filesystem-skills",
        "filesystem-context",
        "memory",
        "plugin-view-context",
      ]
    );
    // A summary reads the transcript; it must not open a server or scan a
    // directory to answer.
    expect(compactionHost.extensions).toStrictEqual([]);

    const dreamingHost = await server.runtime.resolveSessionHost({
      sessionId: "assembly-dreaming-s1",
      model: TEST_MODEL,
      purpose: "memory-dreaming",
    });

    // A Dreaming pass mounts memory and nothing else.
    expect(
      dreamingHost.extensions?.map((extension) => extension.id)
    ).toStrictEqual(["memory"]);
  });

  test("resolveSessionHost forwards explicit Dreaming Memory scopes into its tools", async () => {
    const memoryStore = new ScopedMemoryStore({ paths: server.runtime.paths });
    const scopeRefs: MemoryScopeRef[] = [
      { scope: "operator", scopeId: "operator" },
      { scope: "bot", scopeId: DEFAULT_BOT_ID },
      { scope: "project", scopeId: "dream-project-a" },
      { scope: "project", scopeId: "dream-project-b" },
    ];
    const projectA = { scope: "project", scopeId: "dream-project-a" } as const;
    const projectB = { scope: "project", scopeId: "dream-project-b" } as const;
    await memoryStore.write(projectA, {
      path: "note.md",
      content: "alpha",
      caller: "operator",
    });
    await memoryStore.write(projectB, {
      path: "note.md",
      content: "beta",
      caller: "operator",
    });

    const host = await server.runtime.resolveSessionHost({
      sessionId: "memory-scope-host",
      botId: DEFAULT_BOT_ID,
      model: TEST_MODEL,
      purpose: "memory-dreaming",
      memoryScopes: scopeRefs,
    });
    const agent = await createSessionAgent({
      ...host,
      sessionId: "memory-scope-host",
      store,
      session: new AgentSession({ turns: [] }),
      model: host.model ?? { ref: TEST_MODEL },
      approvalPolicy: "edit",
      purpose: "memory-dreaming",
    });
    const execute = async (
      name: string,
      input: Record<string, unknown>
    ): Promise<{ code: string; output: unknown }> =>
      await (
        agent.tools[name] as unknown as {
          execute: (
            value: Record<string, unknown>
          ) => Promise<{ code: string; output: unknown }>;
        }
      ).execute(input);

    const listed = await execute("memory-list", {});
    const read = await execute("memory-read", {
      scope: "project",
      scopeId: "dream-project-b",
      path: "note.md",
    });
    const write = await execute("memory-write", {
      scope: "project",
      scopeId: "dream-project-a",
      path: "added.md",
      content: "added",
    });
    const edit = await execute("memory-edit", {
      scope: "project",
      scopeId: "dream-project-b",
      path: "note.md",
      oldText: "beta",
      newText: "gamma",
    });
    const removed = await execute("memory-delete", {
      scope: "project",
      scopeId: "dream-project-b",
      path: "note.md",
    });

    expect({
      listed: (listed.output as { files: { scopeId: string; path: string }[] })
        .files,
      read: read.output,
      write: write.code,
      edit: edit.code,
      removed: removed.code,
      saved: memoryStore.readWhole(projectA, "added.md").content,
      remainingB: memoryStore.list(projectB),
    }).toStrictEqual({
      listed: expect.arrayContaining([
        expect.objectContaining({
          scopeId: "dream-project-a",
          path: "note.md",
        }),
        expect.objectContaining({
          scopeId: "dream-project-b",
          path: "note.md",
        }),
      ]),
      read: "beta",
      write: "ok",
      edit: "ok",
      removed: "ok",
      saved: "added",
      remainingB: [],
    });
  });

  test("createSession allows explicitly detaching a project when the Bot has a defaultProjectId", async () => {
    const { bot } = await client.bot.create({
      name: "Project Default Bot",
      defaultProjectId: projectId,
    });

    await client.session.createSession({
      sessionId: "detached-s1",
      botId: bot.id,
      projectId: null,
      model: TEST_MODEL,
      turns: [
        {
          id: "t-detach",
          type: "user",
          createdAt: Date.now(),
          status: "done",
          content: [
            {
              id: "st-detach",
              type: "user",
              createdAt: Date.now(),
              status: "done",
              content: [{ type: "text", text: "hi", createdAt: Date.now() }],
            },
          ],
        },
      ],
    });

    const { session } = await client.session.getSession({
      sessionId: "detached-s1",
    });
    const workspace =
      await server.runtime.resolveSessionWorkspace("detached-s1");

    expect(session?.botId).toBe(bot.id);
    expect(session?.projectId).toBeNull();
    expect(workspace.primaryDir).toBe(bot.workspaceDir);
  });
});
