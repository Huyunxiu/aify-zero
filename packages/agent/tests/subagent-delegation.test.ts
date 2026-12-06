import type { ApprovalPolicy } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import { createSessionAgent } from "../src/agent-factory.js";
import { AgentSession } from "../src/agent-session.js";
import type { Agent } from "../src/agents.js";
import { SessionEventRegistry } from "../src/session-events.js";
import type { AgentStore } from "../src/storage/index.js";
import type { SessionRecord } from "../src/storage/types.js";
import {
  renderSubagentCatalogue,
  SUBAGENT_DEFINITIONS,
} from "../src/subagent/definitions.js";
import { createSubagentFactory } from "../src/subagent/factory.js";
import {
  SubagentSupervisor,
  SubagentUnavailableError,
} from "../src/subagent/supervisor.js";
import { createCreateSubagentTool } from "../src/tools/create-subagent.js";
import type { AgentToolSet } from "../src/types.js";
import { testModel, testResolveModel } from "./helpers/model-target.js";
import { testSandbox } from "./helpers/sandbox.js";
import { unusedSubagents } from "./helpers/unused-subagents.js";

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
  const answer = async (input: { subagent_type?: string; bot_id?: string }) => {
    const tool = createCreateSubagentTool({
      subagents: unusedSubagents()({} as Agent),
      definitions: SUBAGENT_DEFINITIONS,
      delegatableBots: delegateBots,
    });

    const result = await tool.execute?.(
      { description: "A task", prompt: "Do it.", ...input },
      { toolCallId: "call-1", messages: [] } as never
    );

    return result as { code?: string; output?: string } | undefined;
  };

  test("refuses both parameters", async () => {
    const result = await answer({
      subagent_type: "explore",
      bot_id: "bot-reviewer",
    });
    expect(result?.code).toBe("error");
    expect(result?.output).toContain("not both");
  });

  test("refuses no parameter", async () => {
    const result = await answer({});
    expect(result?.code).toBe("error");
    expect(result?.output).toContain("No subagent named");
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

  test("folds an ask into a refusal", async () => {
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

    expect(decision).toMatchObject({ decision: "deny" });
    expect(decision).toHaveProperty("reason");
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

const parentAgent = (
  delegatable: readonly { id: string; name: string; description: string }[]
): Agent =>
  ({
    sessionId: "parent-1",
    context: { model: testModel(), delegatableBots: delegatable },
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

  test("the capability is created by the factory too", async () => {
    const subagents = createSubagentFactory({
      agent: parentAgent(delegateBots),
      store: storeWith(),
      registry: new SessionEventRegistry<AgentToolSet>(),
    });

    // A factory-made capability refuses the same Bot the bound one refuses.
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
