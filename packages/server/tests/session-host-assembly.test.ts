import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { AgentSession, createSessionAgent } from "@workspace/agent";
import type { SessionHostConfig } from "@workspace/agent";
import type { AllowRule } from "@workspace/agent-client";
import { CUSTOM_BOT_TOOL_GROUPS } from "@workspace/agent-client";
import { session_memory_state_table } from "@workspace/db";
import { createHostSandbox } from "@workspace/sandbox";
import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import type { MemoryMountInput } from "../src/memory/adapter";
import { resolveDelegatableBots } from "../src/routers/bot/bot.service";
import type { AppRouterClient } from "../src/routers/index";
import type { AcquireSessionSandboxInput } from "../src/sandbox/registry";
import { createHostAssembly } from "../src/session/host-assembly";
import type { HostAssemblyDeps } from "../src/session/host-assembly";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const PROVIDER_KEY_ENV = "AIFY_PROVIDER_KEY_ASSEMBLY";

const MAIN_MODEL: ModelRef = {
  providerId: "test-provider",
  modelId: "main-model",
};
const TARGET_MODEL: ModelRef = {
  providerId: "test-provider",
  modelId: "target-model",
};
const JUDGE_MODEL: ModelRef = {
  providerId: "test-provider",
  modelId: "judge-model",
};

let server: TestServer;
let client: AppRouterClient;

async function createProject(name: string) {
  const dir = path.join(server.dir, name);
  mkdirSync(dir, { recursive: true });
  const project = await client.project.create({ name, primaryDir: dir });
  if (project === null) {
    throw new Error(`failed to create project ${name}`);
  }
  return project;
}

/** Dependencies for direct assembly tests that control the sandbox or Memory seam. */
function directAssemblyDeps(
  overrides: Partial<HostAssemblyDeps> = {}
): HostAssemblyDeps {
  return {
    bots: server.runtime.botRepo,
    settings: server.runtime.settingsService,
    resolveDirectories: server.runtime.resolveSessionDirectories,
    sandboxes: server.runtime.sandboxes,
    mcpManager: server.runtime.mcpHost.manager,
    paths: server.runtime.paths,
    memoryAdapter: server.runtime.memoryAdapter,
    deliverables: server.runtime.deliverableStore,
    env: server.runtime.env,
    resolveDelegatableBots: (botId) =>
      resolveDelegatableBots(server.runtime.botRepo, botId),
    sessionMetaOf: async (sessionId) => {
      const session = await server.runtime.store.getSessionById(sessionId);
      return session === null
        ? { kind: "side" as const }
        : {
            kind: session.kind,
            ...(session.parentSessionId === null
              ? {}
              : { parentSessionId: session.parentSessionId }),
            approvalPolicy: session.approvalPolicy,
            computerId: session.computerId,
          };
    },
    botTools: () => undefined,
    automationTools: () => undefined,
    ...overrides,
  };
}

describe("session host assembly", () => {
  beforeAll(async () => {
    vi.stubEnv(PROVIDER_KEY_ENV, "env-key");
    server = await createTestServer("aify-host-assembly-", {
      env: { AIFY_SANDBOX_ADAPTER: "host" },
    });
    vi.stubEnv("HOME", server.dir);
    ({ client } = server);
    await client.setting.update({
      timeZone: "Asia/Shanghai",
      approvalJudgeModel: JUDGE_MODEL,
      providers: [
        {
          id: "test-provider",
          name: "Test",
          protocol: "chat-completions",
          baseURL: "https://provider.test/v1",
          apiKey: "stored-key",
          headers: { "X-Trace": "on" },
          active: true,
          models: [
            {
              id: "main-model",
              name: "Main",
              active: true,
              modalities: { input: ["text", "image"], output: ["text"] },
              limit: { context: 128_000 },
            },
            {
              id: "target-model",
              name: "Target",
              active: true,
              reasoning: true,
            },
            { id: "judge-model", name: "Judge", active: true },
            { id: "off-model", name: "Off", active: false },
          ],
        },
        {
          id: "env-provider",
          name: "Env",
          protocol: "chat-completions",
          baseURL: "https://env.test/v1",
          apiKey: "",
          apiKeyEnv: PROVIDER_KEY_ENV,
          active: true,
          models: [{ id: "env-model", name: "Env model", active: true }],
        },
        {
          id: "off-provider",
          name: "Off",
          protocol: "chat-completions",
          baseURL: "https://off.test/v1",
          apiKey: "off-key",
          active: false,
          models: [
            { id: "off-provider-model", name: "Off model", active: true },
          ],
        },
      ],
    });
  });

  afterAll(async () => {
    await server.close();
    vi.unstubAllEnvs();
  });

  describe("the shared host assembly", () => {
    test("exposes provider access through the host model resolver", async () => {
      await server.runtime.store.saveSession({
        id: "model-resolution",
        title: "Model resolution",
        kind: "main",
        approvalPolicy: "edit",
      });
      const host = await server.runtime.resolveSessionHost({
        sessionId: "model-resolution",
        model: MAIN_MODEL,
      });

      expect(host.resolveModel(MAIN_MODEL)).toMatchObject({
        ref: MAIN_MODEL,
        name: "test-provider",
        protocol: "chat-completions",
        baseURL: "https://provider.test/v1",
        apiKey: "stored-key",
        headers: { "X-Trace": "on" },
        inputKinds: ["text", "image"],
      });
      const textTarget = host.resolveModel({
        providerId: "test-provider",
        modelId: "target-model",
      });
      const offModel = host.resolveModel({
        providerId: "test-provider",
        modelId: "off-model",
      });
      const offProvider = host.resolveModel({
        providerId: "off-provider",
        modelId: "off-provider-model",
      });
      const missingModel = host.resolveModel({
        providerId: "test-provider",
        modelId: "missing-model",
      });
      const missingProvider = host.resolveModel({
        providerId: "missing-provider",
        modelId: "main-model",
      });
      expect([
        textTarget?.inputKinds,
        offModel,
        offProvider,
        missingModel,
        missingProvider,
      ]).toStrictEqual([["text"], undefined, undefined, undefined, undefined]);

      const envRef: ModelRef = {
        providerId: "env-provider",
        modelId: "env-model",
      };
      const firstKey = host.resolveModel(envRef)?.apiKey;
      vi.stubEnv(PROVIDER_KEY_ENV, "rotated-key");
      const rotatedKey = host.resolveModel(envRef)?.apiKey;
      expect([firstKey, rotatedKey]).toStrictEqual(["env-key", "rotated-key"]);

      expect(host.modelContextWindows?.["test-provider"]?.["main-model"]).toBe(
        128_000
      );
    });

    test("a provider with a missing env key does not block another provider", async () => {
      await server.runtime.store.saveSession({
        id: "model-isolation",
        title: "Model isolation",
        kind: "main",
        approvalPolicy: "edit",
      });
      const host = await server.runtime.resolveSessionHost({
        sessionId: "model-isolation",
        model: MAIN_MODEL,
      });
      vi.stubEnv(PROVIDER_KEY_ENV, "");
      try {
        expect(() =>
          host.resolveModel({
            providerId: "env-provider",
            modelId: "env-model",
          })
        ).toThrow(PROVIDER_KEY_ENV);
        expect(host.resolveModel(MAIN_MODEL)?.apiKey).toBe("stored-key");
      } finally {
        vi.stubEnv(PROVIDER_KEY_ENV, "env-key");
      }
    });

    test("both resolvers assemble the same Bot facts through one core", async () => {
      const project = await createProject("shared-project");
      const { bot: parent } = await client.bot.create({
        name: "Shared parent",
        defaultApprovalPolicy: "edit",
      });
      const { bot: target } = await client.bot.create({
        name: "Shared worker",
        instructions: "Shared rules.",
        defaultModel: TARGET_MODEL,
        defaultEffort: "high",
        defaultApprovalPolicy: "edit",
        toolGroups: { ...CUSTOM_BOT_TOOL_GROUPS, web: false },
        sandbox: {
          defaultComputerId: null,
          isolationTier: "direct",
          isolateHome: true,
        },
        env: { WORKER_FLAG: "on" },
      });
      await server.runtime.store.saveSession({
        id: "shared-main",
        title: "Shared main",
        botId: target.id,
        projectId: project.id,
        kind: "main",
        approvalPolicy: "edit",
      });

      const mainHost = await server.runtime.resolveSessionHost({
        sessionId: "shared-main",
        botId: target.id,
        model: TARGET_MODEL,
        effort: "high",
        projectId: project.id,
      });
      const resolution = await server.runtime.resolveSubagentHost({
        childSessionId: "shared-child",
        botId: target.id,
        fallbackModel: MAIN_MODEL,
        fallbackEffort: "low",
        parentBotId: parent.id,
        projectId: project.id,
        parentApprovalPolicy: "edit",
      });
      const childHost = resolution.host;
      const sharedFacts = (host: SessionHostConfig) => ({
        model: host.model,
        projectDirs: host.projectDirs,
        projectId: host.projectId,
        botWorkspaceDir: host.botWorkspaceDir,
        enabledToolGroups: host.enabledToolGroups,
        compactionOverrides: host.compactionOverrides,
        modelContextWindows: host.modelContextWindows,
        timeZone: host.timeZone,
        approvalJudgeModel: host.approvalJudgeModel,
        botInstructions: host.botInstructions,
        extensionIds: host.extensions?.map((extension) => extension.id),
        resolveModel: host.resolveModel(MAIN_MODEL),
      });
      const settings = await client.setting.get();
      const workspaceDir = server.runtime.paths.getBotWorkspaceDir(target.id);
      const expectedSharedFacts = {
        model: { ref: TARGET_MODEL, effort: "high" },
        projectDirs: [project.primaryDir, workspaceDir],
        projectId: project.id,
        botWorkspaceDir: workspaceDir,
        enabledToolGroups: target.toolGroups,
        compactionOverrides: settings.compaction,
        modelContextWindows: {
          "test-provider": { "main-model": 128_000 },
          "env-provider": {},
          "off-provider": {},
        },
        timeZone: "Asia/Shanghai",
        approvalJudgeModel: JUDGE_MODEL,
        botInstructions: "Shared rules.",
        extensionIds: [
          "mcp",
          "filesystem-skills",
          "filesystem-context",
          "memory",
          "plugin-view-context",
        ],
        resolveModel: {
          ref: MAIN_MODEL,
          name: "test-provider",
          protocol: "chat-completions",
          baseURL: "https://provider.test/v1",
          apiKey: "stored-key",
          headers: { "X-Trace": "on" },
          inputKinds: ["text", "image"],
        },
      };

      expect(sharedFacts(childHost)).toStrictEqual(expectedSharedFacts);
      expect(sharedFacts(mainHost)).toStrictEqual(expectedSharedFacts);
      expect({
        childBotId: childHost.botId,
        mainBotId: mainHost.botId,
        childBlobOwner: childHost.blobOwnerSessionId,
        mainBlobOwner: mainHost.blobOwnerSessionId,
        sameDeliverables: childHost.deliverables === mainHost.deliverables,
        childDelegatableBots: childHost.delegatableBots,
        mainDelegatableBotCount: mainHost.delegatableBots?.length,
        childBots: childHost.bots,
        childAutomations: childHost.automations,
        botName: resolution.botName,
        model: resolution.model,
        approvalPolicy: resolution.approvalPolicy,
        mainSessionDirExists: existsSync(
          server.runtime.paths.getSessionDir("shared-main")
        ),
        childSessionDirExists: existsSync(
          server.runtime.paths.getSessionDir("shared-child")
        ),
      }).toStrictEqual({
        childBotId: parent.id,
        mainBotId: target.id,
        childBlobOwner: "shared-child",
        mainBlobOwner: "shared-main",
        sameDeliverables: true,
        childDelegatableBots: undefined,
        mainDelegatableBotCount: 0,
        childBots: undefined,
        childAutomations: undefined,
        botName: "Shared worker",
        model: { ref: TARGET_MODEL, effort: "high" },
        approvalPolicy: "edit",
        mainSessionDirExists: true,
        childSessionDirExists: true,
      });
    });

    test("a Delegated Bot falls back to the parent model, and main keeps an explicit absent Project", async () => {
      const { bot: target } = await client.bot.create({
        name: "Fallback Bot",
      });

      const resolution = await server.runtime.resolveSubagentHost({
        childSessionId: "fallback-child",
        botId: target.id,
        fallbackModel: TARGET_MODEL,
        fallbackEffort: "low",
        parentApprovalPolicy: "edit",
      });

      expect(resolution.model).toStrictEqual({
        ref: TARGET_MODEL,
        effort: "low",
      });
      expect("projectId" in resolution.host).toBeFalsy();
      expect(resolution.host.botId).toBeUndefined();

      await server.runtime.store.saveSession({
        id: "explicit-no-project",
        title: "Explicit no project",
        botId: target.id,
        kind: "main",
        approvalPolicy: "edit",
      });
      const mainHost = await server.runtime.resolveSessionHost({
        sessionId: "explicit-no-project",
        botId: target.id,
        model: MAIN_MODEL,
      });
      expect(Object.hasOwn(mainHost, "projectId")).toBeTruthy();
      expect(mainHost.projectId).toBeUndefined();
    });

    test("a child cannot loosen the parent policy, and owning Bot rules apply without a Project", async () => {
      const rule: AllowRule = { kind: "tool", toolName: "echo" };
      const targetRule: AllowRule = { kind: "tool", toolName: "target-only" };
      const { bot: parent } = await client.bot.create({
        name: "Rules parent",
        allowRules: [rule],
        defaultApprovalPolicy: "readonly",
      });
      const { bot: target } = await client.bot.create({
        name: "Rules target",
        allowRules: [targetRule],
        defaultApprovalPolicy: "unrestricted",
      });
      const { bot: readOnlyTarget } = await client.bot.create({
        name: "Read only target",
        defaultApprovalPolicy: "readonly",
      });

      const resolution = await server.runtime.resolveSubagentHost({
        childSessionId: "child-rules",
        botId: target.id,
        fallbackModel: MAIN_MODEL,
        parentBotId: parent.id,
        parentApprovalPolicy: "readonly",
      });
      const stricterTarget = await server.runtime.resolveSubagentHost({
        childSessionId: "child-readonly-target",
        botId: readOnlyTarget.id,
        fallbackModel: MAIN_MODEL,
        parentBotId: parent.id,
        parentApprovalPolicy: "edit",
      });

      expect({
        readOnlyParentPolicy: resolution.approvalPolicy,
        readOnlyTargetPolicy: stricterTarget.approvalPolicy,
        persistentRuleScope: resolution.host.persistentRuleScope,
        projectId: resolution.host.projectId,
        projectDirs: resolution.host.projectDirs,
        allowRules: resolution.host.allowRules,
      }).toStrictEqual({
        readOnlyParentPolicy: "readonly",
        readOnlyTargetPolicy: "readonly",
        persistentRuleScope: "bot",
        projectId: undefined,
        projectDirs: [server.runtime.paths.getBotWorkspaceDir(target.id)],
        allowRules: [rule],
      });
    });

    test("a Delegated Bot mounts the parent Project first, under the parent rule scope", async () => {
      const parentProject = await createProject("parent-project");
      const botRule: AllowRule = { kind: "tool", toolName: "bot-rule" };
      const sessionRule: AllowRule = {
        kind: "tool",
        toolName: "session-rule",
      };
      const projectRule: AllowRule = {
        kind: "tool",
        toolName: "project-rule",
      };
      const { bot: parent } = await client.bot.create({
        name: "Project parent",
        allowRules: [botRule],
      });
      const { bot: target } = await client.bot.create({
        name: "Project target",
        instructions: "Target rules.",
      });
      await server.runtime.store.saveSession({
        id: "parent-allow-session",
        title: "Parent allow session",
        botId: parent.id,
        projectId: parentProject.id,
        kind: "main",
        approvalPolicy: "edit",
      });
      await client.session.setAllowRules({
        sessionId: "parent-allow-session",
        allowRules: [sessionRule],
      });
      await server.runtime.projectRepo.addAllowRule(
        parentProject.id,
        projectRule
      );

      const resolution = await server.runtime.resolveSubagentHost({
        childSessionId: "child-project",
        botId: target.id,
        fallbackModel: MAIN_MODEL,
        parentBotId: parent.id,
        parentSessionId: "parent-allow-session",
        projectId: parentProject.id,
        parentApprovalPolicy: "edit",
      });

      expect({
        projectId: resolution.host.projectId,
        projectDirs: resolution.host.projectDirs,
        persistentRuleScope: resolution.host.persistentRuleScope,
        botInstructions: resolution.host.botInstructions,
        botId: resolution.host.botId,
        botName: resolution.botName,
        allowRules: resolution.host.allowRules,
      }).toStrictEqual({
        projectId: parentProject.id,
        projectDirs: [
          parentProject.primaryDir,
          server.runtime.paths.getBotWorkspaceDir(target.id),
        ],
        persistentRuleScope: "project",
        botInstructions: "Target rules.",
        botId: parent.id,
        botName: "Project target",
        allowRules: [sessionRule, projectRule],
      });
    });

    test("a Delegated Bot reads its target Bot's Memory and cannot write it", async () => {
      const { bot: parent } = await client.bot.create({
        name: "Memory parent",
      });
      const { bot: target } = await client.bot.create({
        name: "Memory target",
        instructions: "Memory rules.",
      });
      for (const [bot, marker] of [
        [target, "target memory fact"],
        [parent, "parent memory fact"],
      ] as const) {
        const dir = server.runtime.paths.getBotMemoryDir(bot.id);
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, "MEMORY.md"), `# Memory\n- ${marker}`);
      }

      const resolution = await server.runtime.resolveSubagentHost({
        childSessionId: "child-memory",
        botId: target.id,
        fallbackModel: MAIN_MODEL,
        parentBotId: parent.id,
        parentApprovalPolicy: "edit",
      });
      const agent = await createSessionAgent({
        ...resolution.host,
        sessionId: "child-memory",
        role: "subagent",
        store: server.runtime.store,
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

    test("the main path mounts Memory with write tools for a Main Session and read tools for a Side Session", async () => {
      const { bot } = await client.bot.create({
        name: "Main memory bot",
        toolGroups: { ...CUSTOM_BOT_TOOL_GROUPS, subagent: false },
      });
      await server.runtime.store.saveSession({
        id: "main-memory",
        title: "Main memory",
        botId: bot.id,
        kind: "main",
        approvalPolicy: "edit",
      });
      await server.runtime.store.saveSession({
        id: "side-memory",
        title: "Side memory",
        botId: bot.id,
        parentSessionId: "main-memory",
        kind: "side",
        approvalPolicy: "edit",
      });
      const mainHost = await server.runtime.resolveSessionHost({
        sessionId: "main-memory",
        botId: bot.id,
        model: MAIN_MODEL,
      });
      const sideHost = await server.runtime.resolveSessionHost({
        sessionId: "side-memory",
        botId: bot.id,
        model: MAIN_MODEL,
      });
      const mainAgent = await createSessionAgent({
        ...mainHost,
        sessionId: "main-memory",
        store: server.runtime.store,
        session: new AgentSession({ turns: [] }),
        model: mainHost.model ?? { ref: MAIN_MODEL },
        approvalPolicy: "edit",
      });
      const sideAgent = await createSessionAgent({
        ...sideHost,
        sessionId: "side-memory",
        store: server.runtime.store,
        session: new AgentSession({ turns: [] }),
        model: sideHost.model ?? { ref: MAIN_MODEL },
        approvalPolicy: "edit",
      });

      expect({
        mainWrite: mainAgent.tools["memory-write"] !== undefined,
        mainRead: mainAgent.tools["memory-read"] !== undefined,
        sideRead: sideAgent.tools["memory-read"] !== undefined,
        sideWrite: sideAgent.tools["memory-write"] !== undefined,
      }).toStrictEqual({
        mainWrite: true,
        mainRead: true,
        sideRead: true,
        sideWrite: false,
      });
    });

    test("the host prefix digest changes with every upstream input that affects the prompt", async () => {
      const project = await createProject("digest-project");
      const { bot } = await client.bot.create({
        name: "Digest Bot",
        instructions: "Digest rules.",
        defaultModel: TARGET_MODEL,
        defaultApprovalPolicy: "edit",
      });
      await server.runtime.store.saveSession({
        id: "digest-session",
        title: "Digest session",
        botId: bot.id,
        projectId: project.id,
        kind: "main",
        approvalPolicy: "edit",
      });
      await server.runtime.store.saveSession({
        id: "digest-session-copy",
        title: "Digest session copy",
        botId: bot.id,
        projectId: project.id,
        kind: "main",
        approvalPolicy: "edit",
      });
      let input: {
        sessionId: string;
        botId: string;
        model: ModelRef;
        effort?: ModelEffort;
        projectId?: string;
      } = {
        sessionId: "digest-session",
        botId: bot.id,
        model: MAIN_MODEL,
        effort: "low",
        projectId: project.id,
      };

      const readDigest = async (
        sessionId = "digest-session"
      ): Promise<string> => {
        const host: SessionHostConfig = await server.runtime.resolveSessionHost(
          { ...input, sessionId }
        );
        const memory = host.extensions?.find(
          (extension) => extension.id === "memory"
        );
        if (memory === undefined) {
          throw new Error("the host did not mount Memory");
        }
        await memory.init({
          tool: () => {},
          instructionsSection: () => {},
          instructionsDigest: () => "rendered",
          on: () => {},
        } as never);
        const [row] = await server.db
          .select({ digest: session_memory_state_table.snapshotPrefixDigest })
          .from(session_memory_state_table)
          .where(eq(session_memory_state_table.sessionId, sessionId));
        if (row?.digest === null || row?.digest === undefined) {
          throw new Error("the memory snapshot did not store a prefix digest");
        }
        return row.digest;
      };

      let digest = await readDigest();
      await expect(readDigest()).resolves.toBe(digest);
      await expect(readDigest("digest-session-copy")).resolves.toBe(digest);
      const expectChange = async (prepare: () => void | Promise<void>) => {
        await prepare();
        const next = await readDigest();
        expect(next).not.toBe(digest);
        digest = next;
      };

      await expectChange(() => {
        input = { ...input, model: TARGET_MODEL };
      });
      await expectChange(() => {
        input = { ...input, effort: "high" };
      });
      await expectChange(async () => {
        await client.bot.update({
          botId: bot.id,
          instructions: "Different digest rules.",
        });
      });
      await expectChange(async () => {
        await client.setting.update({ timeZone: "Europe/Berlin" });
      });
      await expectChange(async () => {
        await client.session.setApprovalPolicy({
          sessionId: "digest-session",
          approvalPolicy: "auto",
        });
      });
      await expectChange(() => {
        input = { ...input, projectId: undefined };
      });
      await expectChange(async () => {
        await client.bot.update({
          botId: bot.id,
          mcp: {
            globalMode: "selected",
            globalServerIds: [],
            servers: [
              {
                id: "digest-mcp",
                name: "digest",
                enabled: true,
                autoApprove: false,
                transport: {
                  type: "http",
                  url: "https://example.test/mcp",
                  headers: {},
                },
              },
            ],
          },
        });
      });
      await expectChange(async () => {
        await client.bot.update({
          botId: bot.id,
          toolGroups: {
            ...CUSTOM_BOT_TOOL_GROUPS,
            shell: false,
            jobs: false,
          },
        });
      });
      await client.setting.update({ timeZone: "Asia/Shanghai" });
    });

    test("a Delegated Bot acquires the sandbox config clamped from the parent and target", async () => {
      const { bot: parent } = await client.bot.create({
        name: "Sandbox parent",
        sandbox: {
          defaultComputerId: null,
          isolationTier: "os",
          isolateHome: false,
        },
      });
      const { bot: target } = await client.bot.create({
        name: "Sandbox target",
        sandbox: {
          defaultComputerId: null,
          isolationTier: "direct",
          isolateHome: true,
        },
      });
      const judged: { sessionId: string; toolName: string }[] = [];
      const acquired: AcquireSessionSandboxInput[] = [];
      const { resolveSubagentHost } = createHostAssembly(
        directAssemblyDeps({
          sandboxes: {
            acquire: (input) => {
              acquired.push(input);
              return Promise.resolve(
                createHostSandbox({
                  id: input.sessionId,
                  projectDirs: input.projectDirs,
                  sessionDir: input.sessionDir,
                })
              );
            },
          },
          onJudgeEvent: (sessionId, event) => {
            judged.push({ sessionId, toolName: event.toolName });
          },
        })
      );

      const resolution = await resolveSubagentHost({
        childSessionId: "child-clamped-sandbox",
        botId: target.id,
        parentBotId: parent.id,
        fallbackModel: MAIN_MODEL,
        parentApprovalPolicy: "edit",
      });
      await resolution.host.onJudgeEvent?.({
        callId: "judge-call",
        toolName: "echo",
        decision: "allow",
      });

      expect(acquired[0]?.sandbox).toStrictEqual({
        defaultComputerId: null,
        isolationTier: "os",
        isolateHome: true,
      });
      expect(judged).toStrictEqual([
        { sessionId: "child-clamped-sandbox", toolName: "echo" },
      ]);
    });

    test("a failed sandbox acquisition does not mount Memory", async () => {
      const { bot } = await client.bot.create({
        name: "Sandbox failure bot",
      });
      await server.runtime.store.saveSession({
        id: "sandbox-failure-session",
        title: "Sandbox failure",
        botId: bot.id,
        kind: "main",
        approvalPolicy: "edit",
      });
      const mounted: MemoryMountInput[] = [];
      const { resolveSessionHost } = createHostAssembly(
        directAssemblyDeps({
          memoryAdapter: {
            mountSession: (input) => {
              mounted.push(input);
              return server.runtime.memoryAdapter.mountSession(input);
            },
          },
          sandboxes: {
            acquire: () => Promise.reject(new Error("sandbox unavailable")),
          },
        })
      );

      await expect(
        resolveSessionHost({
          botId: bot.id,
          model: MAIN_MODEL,
          sessionId: "sandbox-failure-session",
        })
      ).rejects.toThrow("sandbox unavailable");
      expect(mounted).toStrictEqual([]);
    });

    test("a Delegated Bot mounts read-only Memory without a parent session id", async () => {
      const { bot: parent } = await client.bot.create({
        name: "Delegated memory parent",
      });
      const { bot: target } = await client.bot.create({
        name: "Delegated memory target",
      });
      const mounted: MemoryMountInput[] = [];
      const { resolveSubagentHost } = createHostAssembly(
        directAssemblyDeps({
          memoryAdapter: {
            mountSession: (input) => {
              mounted.push(input);
              return server.runtime.memoryAdapter.mountSession(input);
            },
          },
        })
      );

      await resolveSubagentHost({
        childSessionId: "child-memory-mount",
        botId: target.id,
        parentBotId: parent.id,
        parentSessionId: "parent-memory-session",
        fallbackModel: MAIN_MODEL,
        parentApprovalPolicy: "edit",
      });

      expect(mounted).toHaveLength(1);
      const [mount] = mounted;
      expect({
        kind: mount?.kind,
        mode: mount?.mode,
        caller: mount?.caller,
        enabled: mount?.enabled,
        hasParentSessionId: mount !== undefined && "parentSessionId" in mount,
      }).toStrictEqual({
        kind: "subagent",
        mode: "read",
        caller: "main",
        enabled: true,
        hasParentSessionId: false,
      });
    });

    test("routes a project-less Delegated Bot to its own defaultComputerId and keeps a project-attached child on the parent's Computer", async () => {
      await server.runtime.computerRepo.insert({
        id: "comp-linux-delegate",
        name: "Linux Delegate Box",
        transport: "ws",
        status: "online",
        os: "linux",
        arch: "x64",
        shells: ["bash"],
        supportedIsolationTiers: ["direct", "os"],
        defaultIsolationTier: "direct",
      });
      const { bot: parent } = await client.bot.create({
        name: "Delegate Computer Parent",
        delegation: { mode: "all", botIds: [] },
      });
      const { bot: target } = await client.bot.create({
        name: "Linux Specialist Target",
        sandbox: {
          defaultComputerId: "comp-linux-delegate",
          isolationTier: "direct",
          isolateHome: false,
        },
      });
      const localProject = await client.project.create({
        name: "Local Parent Project",
        primaryDir: "/tmp/local-parent-project",
        additionalDirs: [],
      });
      await server.runtime.store.saveSession({
        id: "parent-local-session",
        title: "Parent local",
        botId: parent.id,
        computerId: "local",
        kind: "main",
        approvalPolicy: "edit",
      });

      const acquired: AcquireSessionSandboxInput[] = [];
      const { resolveSessionHost, resolveSubagentHost } = createHostAssembly(
        directAssemblyDeps({
          sandboxes: {
            acquire: (input) => {
              acquired.push(input);
              return Promise.resolve(
                createHostSandbox({
                  id: input.sessionId,
                  projectDirs: input.projectDirs,
                  sessionDir: input.sessionDir,
                })
              );
            },
          },
        })
      );

      const parentHost = await resolveSessionHost({
        sessionId: "parent-local-session",
        botId: parent.id,
        model: MAIN_MODEL,
      });
      const delegatableTarget = parentHost.delegatableBots?.find(
        (entry) => entry.id === target.id
      );

      const projectLess = await resolveSubagentHost({
        childSessionId: "child-remote-projectless",
        botId: target.id,
        parentBotId: parent.id,
        parentSessionId: "parent-local-session",
        fallbackModel: MAIN_MODEL,
        parentApprovalPolicy: "edit",
      });

      const projectAttached = await resolveSubagentHost({
        childSessionId: "child-local-project",
        botId: target.id,
        parentBotId: parent.id,
        parentSessionId: "parent-local-session",
        projectId: localProject!.id,
        fallbackModel: MAIN_MODEL,
        parentApprovalPolicy: "edit",
      });

      expect({
        delegatableDefaultComputerId: delegatableTarget?.defaultComputerId,
        projectLessHostComputerId: projectLess.host.computerId,
        projectLessAcquireComputerId: acquired[1]?.computerId,
        projectAttachedHostComputerId: projectAttached.host.computerId,
        projectAttachedAcquireComputerId: acquired[2]?.computerId,
      }).toStrictEqual({
        delegatableDefaultComputerId: "comp-linux-delegate",
        projectLessHostComputerId: "comp-linux-delegate",
        projectLessAcquireComputerId: "comp-linux-delegate",
        projectAttachedHostComputerId: "local",
        projectAttachedAcquireComputerId: "local",
      });
    });
  });

  describe("the sandbox adapter authority", () => {
    test("a Delegated Bot fails on an unknown sandbox adapter instead of falling back to host", async () => {
      const strictServer = await createTestServer(
        "aify-host-assembly-sandbox-",
        { env: { AIFY_SANDBOX_ADAPTER: "docker" } }
      );

      try {
        await strictServer.client.setting.update({
          providers: [
            {
              id: "test-provider",
              name: "Test",
              protocol: "chat-completions",
              baseURL: "https://provider.test/v1",
              apiKey: "stored-key",
              active: true,
              models: [{ id: "main-model", name: "Main", active: true }],
            },
          ],
        });
        const target = await strictServer.runtime.botService.createBot({
          name: "Unknown adapter target",
        });
        await expect(
          strictServer.runtime.resolveSubagentHost({
            childSessionId: "child-unknown-adapter",
            botId: target.id,
            fallbackModel: MAIN_MODEL,
            parentApprovalPolicy: "edit",
          })
        ).rejects.toThrow('Unknown AIFY_SANDBOX_ADAPTER: "docker"');
      } finally {
        await strictServer.close();
      }
    });
  });

  describe("run progress sidecar model wiring", () => {
    test("forwards configured settings.memoryModel as runProgressModel and omits it when null", async () => {
      await server.runtime.store.saveSession({
        id: "run-progress-model-wiring",
        title: "Run progress model wiring",
        kind: "main",
        approvalPolicy: "edit",
      });

      const withoutMemoryModel = await server.runtime.resolveSessionHost({
        sessionId: "run-progress-model-wiring",
        model: MAIN_MODEL,
      });
      expect(withoutMemoryModel.runProgressModel).toBeUndefined();

      await client.setting.update({ memoryModel: JUDGE_MODEL });
      try {
        const withMemoryModel = await server.runtime.resolveSessionHost({
          sessionId: "run-progress-model-wiring",
          model: MAIN_MODEL,
        });
        expect(withMemoryModel.runProgressModel).toStrictEqual(JUDGE_MODEL);
      } finally {
        await client.setting.update({ memoryModel: null });
      }
    });
  });
});
