import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  AgentSession,
  createSessionAgent,
  McpManager,
  MemoryExtension,
} from "@workspace/agent";
import type { AgentStore } from "@workspace/agent";
import { CUSTOM_BOT_TOOL_GROUPS } from "@workspace/agent-client";
import type { MemoryScopeRef } from "@workspace/agent-client";
import type { BotModel } from "@workspace/db";
import { createHostSandbox } from "@workspace/sandbox";
import type { Sandbox } from "@workspace/sandbox";
import { describe, expect, test } from "vitest";

import { ScopedMemoryStore } from "../src/memory/markdown-dreaming/scoped-memory-store";
import type { BotRepository } from "../src/routers/bot/bot.repository";
import { normalizeBotRow } from "../src/routers/bot/bot.service";
import type {
  ConfiguredModel,
  UserSettings,
} from "../src/routers/settings/settings.schema";
import { USER_SETTINGS_DEFAULTS } from "../src/routers/settings/settings.schema";
import type { AcquireSessionSandboxInput } from "../src/sandbox/registry";
import type { SessionDirectoryResolution } from "../src/session/directories";
import {
  clampSandbox,
  createSubagentHostResolver,
} from "../src/session/subagent-host";

/** A Bot sandbox choice with the defaults this test does not care about. */
const sandbox = (
  adapter: "inherit" | "host" | "isolated" | "apple-container",
  options: { image?: string; isolateHome?: boolean } = {}
) => ({
  adapter,
  isolateHome: options.isolateHome ?? false,
  ...(options.image === undefined ? {} : { image: options.image }),
});

describe(clampSandbox, () => {
  test("keeps the target Bot's level when the parent is weaker", () => {
    expect(
      clampSandbox(sandbox("host"), sandbox("isolated"), {})
    ).toStrictEqual(sandbox("isolated"));
  });

  test("takes the parent's level when the target Bot is weaker", () => {
    expect(
      clampSandbox(sandbox("isolated"), sandbox("host"), {})
    ).toStrictEqual(sandbox("isolated"));
  });

  test("resolves inherit before comparing", () => {
    expect(
      clampSandbox(sandbox("inherit"), sandbox("host"), {
        AIFY_SANDBOX_ADAPTER: "isolated",
      })
    ).toStrictEqual(sandbox("isolated"));
  });

  test("keeps the target Bot's image and isolated home", () => {
    expect(
      clampSandbox(
        sandbox("host"),
        sandbox("apple-container", { image: "alpine", isolateHome: true }),
        {}
      )
    ).toStrictEqual({
      adapter: "apple-container",
      image: "alpine",
      isolateHome: true,
    });
  });
});

const MODEL_REF = { providerId: "test-provider", modelId: "test-model" };

const botRow = (overrides: Partial<BotModel> & { id: string }): BotModel => ({
  name: overrides.id,
  avatarPath: null,
  description: null,
  instructions: null,
  defaultModel: null,
  defaultEffort: null,
  defaultProjectId: null,
  workspaceDir: null,
  defaultApprovalPolicy: "edit",
  allowRules: [],
  toolGroups: { ...CUSTOM_BOT_TOOL_GROUPS },
  sandbox: sandbox("inherit"),
  env: {},
  skills: { globalMode: "none", globalNames: [] },
  mcp: { globalMode: "selected", globalServerIds: [], servers: [] },
  delegation: { mode: "none", botIds: [] },
  includeGlobalContext: false,
  compaction: null,
  deletedAt: null,
  createdAt: new Date(1),
  updatedAt: new Date(1),
  ...overrides,
});

function directoryOf(
  botId: string,
  projectId: string | undefined
): SessionDirectoryResolution {
  const bot = normalizeBotRow(botRow({ id: botId }));
  const workspace = `/bots/${botId}/workspace`;
  return {
    bot,
    botHomeDir: `/bots/${botId}`,
    botWorkspaceDir: workspace,
    botSkillsDir: `/bots/${botId}/skills`,
    primaryDir: projectId === undefined ? workspace : "/project",
    projectDirs:
      projectId === undefined ? [workspace] : ["/project", workspace],
    hasProject: projectId !== undefined,
  };
}

const unusedSandbox = {} as Sandbox;

async function resolveFor(input: {
  parent: Partial<BotModel>;
  target: Partial<BotModel>;
  /** `null` proves a parent with no Project attached. */
  projectId?: string | null;
}) {
  const rows = new Map<string, BotModel>([
    ["parent-bot", botRow({ id: "parent-bot", ...input.parent })],
    [
      "target-bot",
      botRow({
        id: "target-bot",
        instructions: "Target rules",
        ...input.target,
      }),
    ],
  ]);
  const tempDir = mkdtempSync(path.join(tmpdir(), "subagent-host-"));

  const settings: UserSettings = {
    ...USER_SETTINGS_DEFAULTS,
    providers: [
      {
        id: MODEL_REF.providerId,
        name: "Test",
        protocol: "openai-chat",
        baseURL: "http://127.0.0.1:1",
        apiKey: "test",
        active: true,
        models: [{ id: MODEL_REF.modelId, name: "Test", active: true }],
      },
    ],
  };

  const acquired: AcquireSessionSandboxInput[] = [];

  const resolve = createSubagentHostResolver({
    bots: {
      findById: (id: string) => Promise.resolve(rows.get(id) ?? null),
    } as unknown as BotRepository,
    settings: {
      findConfiguredModel: (ref) =>
        Promise.resolve({
          ref,
          provider: settings.providers[0]!,
          model: settings.providers[0]!.models[0]!,
        } satisfies ConfiguredModel),
      getUserSettings: () => Promise.resolve(settings),
    },
    resolveDirectories: (request) =>
      Promise.resolve(
        directoryOf(request.botId ?? "target-bot", request.projectId)
      ),
    sandboxes: {
      acquire: (request) => {
        acquired.push(request);
        return Promise.resolve(unusedSandbox);
      },
    },
    mcpManager: new McpManager(),
    paths: {
      getSessionDir: (id) => path.join(tempDir, "sessions", id),
      getBotWorkspaceDir: (id) => `/bots/${id}/workspace`,
    },
    memoryAdapter: {
      mountSession: (mount) => {
        const memoryStore = new ScopedMemoryStore({
          paths: {
            getOperatorMemoryDir: () => path.join(tempDir, "operator-memory"),
            getBotMemoryDir: (id) => path.join(tempDir, "memory", id),
            getProjectMemoryDir: (id) =>
              path.join(tempDir, "project-memory", id),
          },
        });
        const refs: MemoryScopeRef[] = [
          { scope: "operator", scopeId: "operator" },
          { scope: "bot", scopeId: mount.botId },
          ...(mount.projectId === undefined
            ? []
            : [{ scope: "project" as const, scopeId: mount.projectId }]),
        ];
        const findRef = (
          resolved: "operator" | "bot" | "project" = "bot"
        ): MemoryScopeRef => {
          const ref = refs.find((entry) => entry.scope === resolved);
          if (!ref) {
            throw new Error(`Memory scope "${resolved}" is unavailable.`);
          }
          return ref;
        };
        return Promise.resolve(
          new MemoryExtension({
            id: "memory",
            mode: mount.mode,
            caller: mount.caller,
            memory: {
              scopes: refs.map((ref) => ref.scope),
              list: (query) =>
                Promise.resolve(
                  (query?.scope ? [findRef(query.scope)] : refs).flatMap(
                    (ref) =>
                      memoryStore
                        .list(ref)
                        .map((file) => ({ ...file, scopeId: ref.scopeId }))
                  )
                ),
              read: (query) =>
                Promise.resolve(memoryStore.read(findRef(query.scope), query)),
              snapshot: () =>
                Promise.resolve(memoryStore.buildSnapshot(refs).text),
              write: () => {
                throw new Error("read-only");
              },
              edit: () => {
                throw new Error("read-only");
              },
              remove: () => {
                throw new Error("read-only");
              },
            },
            recall: {
              search: () => Promise.resolve({ hits: [], total: 0 }),
              read: () =>
                Promise.resolve({
                  title: "",
                  turns: [],
                  total: 0,
                  nextOffset: null,
                }),
            },
          })
        );
      },
    },
    env: {},
  });

  const resolution = await resolve({
    childSessionId: "child-1",
    botId: "target-bot",
    fallbackModel: MODEL_REF,
    parentBotId: "parent-bot",
    projectId:
      input.projectId === null ? undefined : (input.projectId ?? "project-1"),
    parentApprovalPolicy: input.parent.defaultApprovalPolicy ?? "edit",
  });

  return { acquired, resolution, tempDir };
}

describe("the Delegated Bot host", () => {
  test("takes the stricter policy and the stricter sandbox from the two Bots", async () => {
    const { acquired, resolution } = await resolveFor({
      parent: {
        defaultApprovalPolicy: "edit",
        sandbox: sandbox("isolated"),
      },
      target: {
        defaultApprovalPolicy: "readonly",
        sandbox: sandbox("host"),
      },
    });

    expect(resolution.approvalPolicy).toBe("readonly");
    expect(acquired[0]).toMatchObject({
      sessionId: "child-1",
      sandbox: sandbox("isolated"),
    });
  });

  test("reads its own Bot's memory and gets no write tool", async () => {
    const { resolution, tempDir } = await resolveFor({
      parent: {},
      target: {},
    });
    // The target Bot's Memory Index must reach the child; the parent's must not.
    for (const [botId, marker] of [
      ["target-bot", "target memory fact"],
      ["parent-bot", "parent memory fact"],
    ] as const) {
      const dir = path.join(tempDir, "memory", botId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "MEMORY.md"), `# Memory\n- ${marker}`);
    }

    const sessionDir = path.join(tmpdir(), "aify-delegated-child-1");
    const agent = await createSessionAgent({
      ...resolution.host,
      sandbox: createHostSandbox({
        id: "child-1",
        projectDirs: resolution.host.projectDirs,
        sessionDir,
      }),
      sessionId: "child-1",
      role: "subagent",
      store: {} as AgentStore,
      session: new AgentSession({ turns: [] }),
      model: resolution.model,
      approvalPolicy: resolution.approvalPolicy,
    });

    expect({
      read: agent.tools["memory-read"] !== undefined,
      search: agent.tools["search-transcripts"] !== undefined,
      write: agent.tools["memory-write"],
      edit: agent.tools["memory-edit"],
      delete: agent.tools["memory-delete"],
      targetFact: agent.instructions?.includes("target memory fact"),
      parentFact: agent.instructions?.includes("parent memory fact"),
    }).toStrictEqual({
      read: true,
      search: true,
      write: undefined,
      edit: undefined,
      delete: undefined,
      targetFact: true,
      parentFact: false,
    });
  });

  test("offers the Bot scope when the parent has no Project, even if the target Bot defaults to one", async () => {
    const withoutParentProject = await resolveFor({
      parent: {},
      target: { defaultProjectId: "project-1" },
      projectId: null,
    });
    const withParentProject = await resolveFor({
      parent: { defaultProjectId: "project-1" },
      target: {},
    });

    expect(withoutParentProject.resolution.host.persistentRuleScope).toBe(
      "bot"
    );
    expect(withoutParentProject.resolution.host.projectDirs).toContain(
      "/project"
    );
    expect(withParentProject.resolution.host.persistentRuleScope).toBe(
      "project"
    );
  });

  test("keeps the owner Bot's rules when the child runs in the target's default Project", async () => {
    const rule = { kind: "tool" as const, toolName: "echo" };
    const { resolution } = await resolveFor({
      parent: { allowRules: [rule] },
      target: { defaultProjectId: "project-1" },
      projectId: null,
    });

    expect(resolution.host.allowRules).toContainEqual(rule);
  });

  test("cannot loosen a read-only parent", async () => {
    const { resolution } = await resolveFor({
      parent: { defaultApprovalPolicy: "readonly" },
      target: { defaultApprovalPolicy: "unrestricted" },
    });

    expect(resolution.approvalPolicy).toBe("readonly");
  });

  test("mounts the parent Project with the target Bot Workspace", async () => {
    const { resolution } = await resolveFor({ parent: {}, target: {} });

    expect(resolution.host.projectDirs).toStrictEqual([
      "/project",
      "/bots/target-bot/workspace",
    ]);
  });

  test("runs the target Bot's own instructions under the parent's owning Bot", async () => {
    const { resolution } = await resolveFor({ parent: {}, target: {} });

    expect(resolution.host.botInstructions).toBe("Target rules");
    expect(resolution.host.botId).toBe("parent-bot");
    expect(resolution.botName).toBe("target-bot");
  });
});
