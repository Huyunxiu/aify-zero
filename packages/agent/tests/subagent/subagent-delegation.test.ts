import type {
  ApprovalPolicy,
  EnqueueInboxInput,
  InboxItem,
} from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import { createSessionAgent } from "../../src/agent-factory.js";
import { AgentSession } from "../../src/agent-session.js";
import type { Agent } from "../../src/agents.js";
import type { BotToolsPort } from "../../src/extensions/capabilities.js";
import { SessionEventRegistry } from "../../src/session-events.js";
import type { AgentStore } from "../../src/storage/index.js";
import type { SessionRecord, SessionWrite } from "../../src/storage/types.js";
import { buildPromptTurn } from "../../src/subagent/create.js";
import {
  renderSubagentCatalogue,
  SUBAGENT_DEFINITIONS,
} from "../../src/subagent/definitions.js";
import type {
  DelegatedAgentInput,
  SubagentHostRequest,
} from "../../src/subagent/delegation.js";
import {
  SubagentSupervisor,
  SubagentUnavailableError,
} from "../../src/subagent/supervisor.js";
import { createCreateSubagentTool } from "../../src/tools/create-subagent.js";
import type { AgentToolSet } from "../../src/types.js";
import { testModel, testResolveModel } from "../helpers/model-target.js";
import { testSandbox } from "../helpers/sandbox.js";
import { unusedSubagents } from "../helpers/unused-subagents.js";

const delegateBots = [
  { id: "bot-reviewer", name: "Reviewer", description: "Reviews a diff" },
];

describe("the Subagent catalog", () => {
  test("lists a Delegatable Bot by id and name", () => {
    const catalogue = renderSubagentCatalogue(delegateBots);

    expect(catalogue).toContain("### Delegatable Bots");
    expect(catalogue).toContain("`bot-reviewer`");
    expect(catalogue).toContain("**Reviewer**");
    expect(catalogue).toContain("Reviews a diff");
    expect(catalogue).toContain("Pass `bot_id` instead of `subagent_type`");
  });

  test("says nothing about Bots when the Bot delegates to nothing", () => {
    expect(renderSubagentCatalogue([])).not.toContain("Delegatable Bots");
  });
});

describe("create-subagent with either a type or a Bot", () => {
  const buildTool = () =>
    createCreateSubagentTool({
      subagents: unusedSubagents()({} as Agent),
      definitions: SUBAGENT_DEFINITIONS,
      delegatableBots: delegateBots,
    });

  const answer = async (input: { subagent_type?: string; bot_id?: string }) => {
    const tool = buildTool();

    const result = await tool.execute?.(
      { description: "A task", prompt: "Do it.", ...input },
      { toolCallId: "call-1", messages: [] } as never
    );

    return result as { code?: string; output?: string } | undefined;
  };

  const parsedBy = (value: unknown) =>
    (
      buildTool().inputSchema as unknown as {
        safeParse: (input: unknown) => { success: boolean };
      }
    ).safeParse(value);

  test("the schema refuses both parameters", () => {
    const parsed = parsedBy({
      description: "A task",
      prompt: "Do it.",
      subagent_type: "explore",
      bot_id: "bot-reviewer",
    });

    expect(parsed.success).toBeFalsy();
  });

  test("the schema refuses no parameter", () => {
    const parsed = parsedBy({
      description: "A task",
      prompt: "Do it.",
    });

    expect(parsed.success).toBeFalsy();
  });

  test("refuses a Bot the policy does not allow", async () => {
    const result = await answer({ bot_id: "bot-unknown" });
    expect(result?.code).toBe("error");
    expect(result?.output).toContain("bot-unknown");
  });
});

describe("the agent a Delegated Bot runs as", () => {
  const build = async (
    options: {
      approvalPolicy?: ApprovalPolicy;
      instructions?: string;
      toolGroups?: Record<string, boolean>;
      toolApprovalPattern?: () => Promise<{ decision: "ask" }>;
      bots?: BotToolsPort;
    } = {}
  ) =>
    await createSessionAgent({
      sessionId: "child-1",
      role: "subagent",
      store: {} as AgentStore,
      session: new AgentSession({ turns: [] }),
      model: { ref: testModel() },
      resolveModel: testResolveModel,
      projectDirs: ["/tmp"],
      sessionDir: "/tmp/child-1",
      sandbox: testSandbox("/tmp", "/tmp/child-1"),
      approvalPolicy: options.approvalPolicy ?? "edit",
      delegatableBots: delegateBots,
      ...(options.instructions === undefined
        ? {}
        : { instructions: options.instructions }),
      ...(options.toolGroups === undefined
        ? {}
        : { enabledToolGroups: options.toolGroups }),
      ...(options.toolApprovalPattern === undefined
        ? {}
        : { toolApprovalPattern: options.toolApprovalPattern }),
      ...(options.bots === undefined ? {} : { bots: options.bots }),
    });

  test("reads the Subagent preamble, then the target Bot's instructions", async () => {
    const agent = await build({ instructions: "Answer as the specialist." });

    expect(agent.instructions).toContain(
      "You are a subagent launched by a parent agent"
    );
    expect(agent.instructions).toContain("Answer as the specialist.");
    // Every section was composed in its Subagent form; none is inherited.
    expect(agent.context.instructionsSections).toStrictEqual([]);
    // The core rules arrive in their Subagent form, not the main one.
    expect(agent.instructions).toContain("## How to work");
  });

  test("cannot delegate, ask the user, or offer a Bot to start", async () => {
    const agent = await build({ toolGroups: { subagent: true } });

    expect(Object.hasOwn(agent.tools, "create-subagent")).toBeFalsy();
    expect(Object.hasOwn(agent.tools, "list-agents")).toBeFalsy();
    expect(Object.hasOwn(agent.tools, "questionnaire")).toBeFalsy();
  });

  test("never gets the Bot management tools, even when the target Bot enables them", async () => {
    const refusingPort: BotToolsPort = {
      list: () => Promise.reject(new Error("not used")),
      get: () => Promise.reject(new Error("not used")),
      create: () => Promise.reject(new Error("not used")),
      update: () => Promise.reject(new Error("not used")),
    };
    const agent = await build({
      toolGroups: { bots: true },
      bots: refusingPort,
    });

    expect(Object.hasOwn(agent.tools, "list-bots")).toBeFalsy();
    expect(Object.hasOwn(agent.tools, "get-bot")).toBeFalsy();
    expect(Object.hasOwn(agent.tools, "create-bot")).toBeFalsy();
    expect(Object.hasOwn(agent.tools, "update-bot")).toBeFalsy();
    expect(agent.instructions).not.toContain("## Bot management");
  });

  test("passes an ask through, so a person can answer it", async () => {
    const agent = await build({
      approvalPolicy: "edit",
      toolApprovalPattern: () => Promise.resolve({ decision: "ask" }),
    });

    const decision = await agent.toolApprovalPattern?.({
      sessionId: "child-1",
      turnId: "turn-1",
      stepId: "step-1",
      toolCallId: "call-1",
      toolName: "mcp__server__unannotated",
      input: {},
      messages: [],
    });

    expect(decision).toMatchObject({ decision: "ask" });
  });
});

/** A store the supervisor can read a seeded child from. */
const storeWith = (child: Partial<SessionRecord> = {}): AgentStore =>
  ({
    listChildSessions: () =>
      Promise.resolve([
        {
          id: "child-1",
          title: "child",
          metadata: { subagentType: "bot" },
          botId: "parent-bot",
          delegateBotId: "bot-revoked",
          projectId: null,
          kind: "subagent",
          activeHeadId: null,
          activeStreamId: null,
          status: "done",
          forkedFromSessionId: null,
          parentSessionId: "parent-1",
          parentToolCallId: "call-1",
          subagentName: "AGENT-1",
          lastPayload: null,
          approvalPolicy: "edit",
          deletedAt: null,
          createdAt: new Date(1),
          updatedAt: new Date(1),
          ...child,
        },
      ]),
    findSessionBySubagentName: () =>
      Promise.resolve({
        id: "child-1",
        title: "child",
        metadata: { subagentType: "bot" },
        botId: "parent-bot",
        delegateBotId: "bot-revoked",
        projectId: null,
        kind: "subagent",
        activeHeadId: null,
        activeStreamId: null,
        status: "done",
        forkedFromSessionId: null,
        parentSessionId: "parent-1",
        parentToolCallId: "call-1",
        subagentName: "AGENT-1",
        lastPayload: null,
        approvalPolicy: "edit",
        deletedAt: null,
        createdAt: new Date(1),
        updatedAt: new Date(1),
        ...child,
      } as SessionRecord),
    getSessionById: () => Promise.resolve(null),
    listInboxItems: () => Promise.resolve([]),
  }) as unknown as AgentStore;

/** A store that can write the one child row a delegated start makes. */
const writableStore = (): AgentStore => {
  const rows = new Map<string, SessionRecord>();
  let seq = 0;

  return {
    saveSession: (write: SessionWrite) => {
      seq += 1;
      rows.set(write.id, {
        id: write.id,
        title: write.title,
        metadata: write.metadata ?? {},
        botId: write.botId ?? "default",
        delegateBotId: write.delegateBotId ?? null,
        projectId: write.projectId ?? null,
        ...(write.computerId === undefined
          ? {}
          : { computerId: write.computerId }),
        kind: write.kind ?? "main",
        activeHeadId: null,
        activeStreamId: null,
        status: "idle",
        forkedFromSessionId: null,
        parentSessionId: write.parentSessionId ?? null,
        parentToolCallId: write.parentToolCallId ?? null,
        subagentName: write.subagentName ?? null,
        lastPayload: null,
        approvalPolicy: write.approvalPolicy ?? "edit",
        deletedAt: null,
        createdAt: new Date(seq),
        updatedAt: new Date(seq),
      });
      return Promise.resolve(true);
    },
    findSessionByParentToolCall: () => Promise.resolve(null),
    listChildSessions: () => Promise.resolve([...rows.values()]),
    getSessionById: (id: string) => Promise.resolve(rows.get(id) ?? null),
    getBranchTurns: () => Promise.resolve([]),
    listInboxItems: () => Promise.resolve([]),
  } as unknown as AgentStore;
};

const parentAgent = (
  delegatable: readonly { id: string; name: string; description: string }[]
): Agent =>
  ({
    sessionId: "parent-1",
    context: {
      model: testModel(),
      delegatableBots: delegatable,
      instructionsSections: [],
    },
    tools: {},
    toolExposure: new Map(),
    toolRoute: new Map(),
    resolveModel: testResolveModel,
    approvalPolicy: "edit",
    extensions: { capability: () => {} },
  }) as unknown as Agent;

const supervisorFor = (store: AgentStore) =>
  new SubagentSupervisor({
    store,
    registry: new SessionEventRegistry<AgentToolSet>(),
  });

const settledDelegatedStore = () => {
  const earlier = buildPromptTurn("Earlier brief.");
  const row: SessionRecord = {
    id: "child-1",
    title: "child",
    metadata: { subagentType: "bot" },
    botId: "parent-bot",
    delegateBotId: "bot-reviewer",
    projectId: "project-1",
    kind: "subagent",
    activeHeadId: earlier.id,
    activeStreamId: null,
    status: "done",
    forkedFromSessionId: null,
    parentSessionId: "parent-1",
    parentToolCallId: "call-1",
    subagentName: "AGENT-1",
    lastPayload: null,
    approvalPolicy: "edit",
    deletedAt: null,
    createdAt: new Date(1),
    updatedAt: new Date(1),
  };
  const items: InboxItem[] = [];
  let seq = 0;

  return {
    findSessionBySubagentName: () => Promise.resolve(row),
    getSessionById: (id: string) => Promise.resolve(id === row.id ? row : null),
    listChildSessions: () => Promise.resolve([row]),
    getBranchTurns: () =>
      Promise.resolve([
        {
          id: earlier.id,
          sessionId: row.id,
          type: "user",
          metadata: {},
          parentId: null,
          status: "done" as const,
          detail: null,
          summary: null,
          runId: null,
          completedAt: null,
          createdAt: new Date(1),
          updatedAt: new Date(1),
          content: earlier,
        },
      ]),
    insertInboxItem: (input: EnqueueInboxInput) => {
      seq += 1;
      const item: InboxItem = {
        ...input,
        seq,
        id: `item-${seq}`,
        createdAt: seq,
      };
      items.push(item);
      return Promise.resolve(item);
    },
    listInboxItems: () => Promise.resolve([...items]),
  } as unknown as AgentStore;
};

describe("Bot Delegation authority", () => {
  test("refuses to start a Bot the policy does not allow", async () => {
    const subagents = supervisorFor(storeWith()).forParent(parentAgent([]));

    await expect(
      subagents.create({
        botId: "bot-revoked",
        prompt: "Do it.",
        description: "A task",
        toolCallId: "call-1",
      })
    ).rejects.toBeInstanceOf(SubagentUnavailableError);
  });

  test("a message to a settled Delegated Bot resumes the same child with its history", async () => {
    const hosts: SubagentHostRequest[] = [];
    const builds: DelegatedAgentInput[] = [];
    const supervisor = new SubagentSupervisor({
      store: settledDelegatedStore(),
      registry: new SessionEventRegistry<AgentToolSet>(),
      resolveSubagentHost: (request) => {
        hosts.push(request);
        return Promise.resolve({
          host: {
            projectDirs: ["/tmp"],
            sessionDir: "/tmp/child",
            sandbox: testSandbox("/tmp", "/tmp/child"),
            resolveModel: testResolveModel,
            botId: "parent-bot",
          },
          model: { ref: testModel("specialist") },
          approvalPolicy: "edit",
          botName: "Reviewer",
          botAvatarPath: null,
        });
      },
      createDelegatedAgent: (input) => {
        builds.push(input);
        return Promise.reject(new Error("assembled"));
      },
    });

    await expect(
      supervisor
        .forParent(parentAgent(delegateBots))
        .handoff({ name: "AGENT-1", text: "One more thing.", dedupeKey: "k" })
    ).rejects.toThrow("assembled");

    expect(hosts[0]).toMatchObject({
      childSessionId: "child-1",
      botId: "bot-reviewer",
    });
    expect(builds[0]?.sessionId).toBe("child-1");
    expect(builds[0]?.turns).toHaveLength(1);
  });

  test("refuses a message to a Delegated Bot that the policy dropped", async () => {
    const subagents = supervisorFor(storeWith()).forParent(parentAgent([]));

    await expect(
      subagents.handoff({
        name: "AGENT-1",
        text: "One more thing.",
        dedupeKey: "k",
      })
    ).rejects.toBeInstanceOf(SubagentUnavailableError);
  });

  test("resolves the target Bot's host and assembles through the composition root", async () => {
    const hosts: SubagentHostRequest[] = [];
    const builds: DelegatedAgentInput[] = [];
    const supervisor = new SubagentSupervisor({
      store: writableStore(),
      registry: new SessionEventRegistry<AgentToolSet>(),
      resolveSubagentHost: (request) => {
        hosts.push(request);
        return Promise.resolve({
          host: {
            projectDirs: ["/tmp"],
            sessionDir: "/tmp/child",
            sandbox: testSandbox("/tmp", "/tmp/child"),
            resolveModel: testResolveModel,
            botId: "parent-bot",
          },
          model: { ref: testModel("specialist") },
          approvalPolicy: "readonly",
          botName: "Reviewer",
          botAvatarPath: null,
        });
      },
      createDelegatedAgent: (input) => {
        builds.push(input);
        return Promise.reject(new Error("assembled"));
      },
    });
    const parent = {
      sessionId: "parent-1",
      context: {
        model: testModel(),
        modelEffort: "high",
        botId: "parent-bot",
        projectId: "project-1",
        delegatableBots: delegateBots,
        instructionsSections: [],
      },
      tools: {},
      toolExposure: new Map(),
      toolRoute: new Map(),
      resolveModel: testResolveModel,
      approvalPolicy: "edit",
      extensions: { capability: () => {} },
    } as unknown as Agent;

    await expect(
      supervisor.forParent(parent).create({
        botId: "bot-reviewer",
        prompt: "Do it.",
        description: "A task",
        toolCallId: "call-1",
      })
    ).rejects.toThrow("assembled");

    expect(hosts[0]).toMatchObject({
      botId: "bot-reviewer",
      parentBotId: "parent-bot",
      projectId: "project-1",
      parentApprovalPolicy: "edit",
      fallbackModel: testModel(),
      fallbackEffort: "high",
    });
    expect(builds[0]).toMatchObject({
      name: "delegated-bot:AGENT-1",
      model: { ref: testModel("specialist") },
      approvalPolicy: "readonly",
    });
    expect(builds[0]?.turns).toHaveLength(1);
  });

  test("persists a project-less Delegated Bot's defaultComputerId and inherits the parent's Computer when a Project is attached", async () => {
    const store = writableStore();
    const delegatable = [
      {
        id: "bot-linux",
        name: "Linux Bot",
        description: "Runs on Linux",
        defaultComputerId: "comp-linux",
      },
    ];
    const supervisor = new SubagentSupervisor({
      store,
      registry: new SessionEventRegistry<AgentToolSet>(),
      resolveSubagentHost: () =>
        Promise.resolve({
          host: {
            projectDirs: ["/tmp"],
            sessionDir: "/tmp/child",
            sandbox: testSandbox("/tmp", "/tmp/child"),
            resolveModel: testResolveModel,
            botId: "parent-bot",
          },
          model: { ref: testModel("specialist") },
          approvalPolicy: "edit",
          botName: "Linux Bot",
          botAvatarPath: null,
        }),
      createDelegatedAgent: () => Promise.reject(new Error("assembled")),
    });

    const projectLessParent = {
      sessionId: "parent-projectless",
      context: {
        model: testModel(),
        botId: "parent-bot",
        computerId: "local",
        delegatableBots: delegatable,
        instructionsSections: [],
      },
      tools: {},
      toolExposure: new Map(),
      toolRoute: new Map(),
      resolveModel: testResolveModel,
      approvalPolicy: "edit",
      extensions: { capability: () => {} },
    } as unknown as Agent;

    await expect(
      supervisor.forParent(projectLessParent).create({
        botId: "bot-linux",
        prompt: "Check kernel.",
        description: "Linux check",
        toolCallId: "call-linux",
      })
    ).rejects.toThrow("assembled");

    const projectAttachedParent = {
      sessionId: "parent-project",
      context: {
        model: testModel(),
        botId: "parent-bot",
        projectId: "proj-mac",
        computerId: "comp-mac",
        delegatableBots: delegatable,
        instructionsSections: [],
      },
      tools: {},
      toolExposure: new Map(),
      toolRoute: new Map(),
      resolveModel: testResolveModel,
      approvalPolicy: "edit",
      extensions: { capability: () => {} },
    } as unknown as Agent;

    await expect(
      supervisor.forParent(projectAttachedParent).create({
        botId: "bot-linux",
        prompt: "Check repo.",
        description: "Project check",
        toolCallId: "call-project",
      })
    ).rejects.toThrow("assembled");

    const children = await store.listChildSessions("parent-projectless");
    expect(
      children.map((row) => ({
        parentSessionId: row.parentSessionId,
        computerId: row.computerId,
      }))
    ).toStrictEqual([
      { parentSessionId: "parent-projectless", computerId: "comp-linux" },
      { parentSessionId: "parent-project", computerId: "comp-mac" },
    ]);
  });

  test("a capability bound to the parent refuses the same Bot", async () => {
    const subagents = new SubagentSupervisor({
      store: storeWith(),
      registry: new SessionEventRegistry<AgentToolSet>(),
    }).forParent(parentAgent(delegateBots));

    await expect(
      subagents.create({
        botId: "bot-revoked",
        prompt: "Do it.",
        description: "A task",
        toolCallId: "call-1",
      })
    ).rejects.toBeInstanceOf(SubagentUnavailableError);
  });
});
