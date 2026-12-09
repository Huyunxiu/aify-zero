import type { ApprovalPolicy, BotToolGroups } from "@workspace/agent-client";
import {
  CUSTOM_BOT_TOOL_GROUPS,
  DEFAULT_APPROVAL_POLICY,
} from "@workspace/agent-client";
import type { Sandbox } from "@workspace/sandbox";
import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";

import { AgentContext } from "./agent-context";
import type { ModelContextWindows } from "./agent-context";
import type { AgentSession } from "./agent-session";
import { Agent } from "./agents";
import { classifyTool } from "./approval-classes";
import type { ApprovalClassResolver } from "./approval-policy";
import { policyAnswer, resolveServiceDecision } from "./approval-policy";
import type { CompactionPolicyOverrides } from "./compaction/types";
import { joinBlocks } from "./extensions/block";
import {
  ApprovalPolicyExtension,
  AutomationsToolsExtension,
  BotsToolsExtension,
  CompactionExtension,
  CoreInstructionsExtension,
  FileToolsExtension,
  JobsToolsExtension,
  QuestionnaireExtension,
  ShellToolsExtension,
  SubagentExtension,
  TimersToolsExtension,
  TitleExtension,
  ToolCatalogExtension,
  WebToolsExtension,
} from "./extensions/builtin";
import { MAIN_INSTRUCTIONS } from "./extensions/builtin/core-instructions";
import type {
  AutomationToolsPort,
  BotToolsPort,
  Subagents,
} from "./extensions/capabilities";
import { EnvironmentExtension } from "./extensions/environment";
import type { TaskTracker } from "./extensions/lifecycle";
import type { Extension } from "./extensions/types";
import type { NoticeWriter } from "./inbox/notice-writer";
import type { SteeringSignal } from "./inbox/steering";
import type { JobRegistry } from "./jobs/registry";
import type { ModelTargetResolver } from "./kernel/model-gateway";
import type { AgentStore } from "./storage";
import { renderSubagentInstructions } from "./subagent/create";
import { SUBAGENT_PREAMBLE_TEXT } from "./subagent/definitions";
import type { DelegatableBot } from "./subagent/delegation";
import { bindSessionTimers } from "./timers/session-timers";
import type { TimerStore } from "./timers/types";
import type { ToolApprovalPattern } from "./tool-approval";
import { evaluateToolApproval } from "./tool-approval";
import { catalogEntries } from "./tool-catalog/catalog";
import type { JobToolOptions } from "./tools/jobs";

/**
 * Composes the host's rules with the session's policy.
 *
 * The host answers first (the MCP annotation rules); the policy answers for the
 * class, and the two fold through `resolveServiceDecision`: the policy closes a
 * host's `ask`, and a refusal on either side stands. The class table replaced
 * the hard-coded set, so one place answers who gets asked for a built-in tool.
 */
function createToolApprovalPattern(input: {
  host: ToolApprovalPattern | undefined;
  policy: ApprovalPolicy;
  resolveClass: ApprovalClassResolver;
}): ToolApprovalPattern {
  return async (request) => {
    const toolClass = input.resolveClass(request);
    // The host side can throw: `evaluateToolApproval` treats a throw as no opinion, so a bad rule does not stop the Turn.
    const host = await evaluateToolApproval(input.host, request);

    return resolveServiceDecision(host, policyAnswer(input.policy, toolClass));
  };
}

/** Classify by the built-in table when no annotation is known. An MCP Tool falls to unknown, and the policy has no opinion. */
const defaultResolveApprovalClass: ApprovalClassResolver = (request) =>
  classifyTool(request.toolName);

export interface SessionModel {
  /** Initial model reference used by the session. */
  ref: ModelRef;
  effort?: ModelEffort;
}

/**
 * What one assembly is for.
 *
 * A `turn` assembly is the full agent: tools, MCP, skills, context, and the
 * title task. A `compaction` assembly runs one manual compaction, which needs
 * the compaction extension and nothing else: mounting MCP would cold-start
 * servers that the summary never calls. A `memory-consolidation` assembly is an
 * offline pass: it mounts only the Bot Memory extension, so it can change memory
 * and read transcripts and cannot run a command or touch a workspace file.
 */
export type SessionAssemblyPurpose =
  | "turn"
  | "compaction"
  | "memory-consolidation";

/**
 * Host-owned environment facts for assembling one session agent.
 *
 * Resolved by the host on each run start; runtime-owned objects (`store`,
 * `session`, `subagentFactory`, `notices`, `jobs`, `timers`, `steering`,
 * `approvalPolicy`) stay inside `packages/agent`.
 */
export interface SessionHostConfig {
  /** Authoritative resolved model and effort; overrides the run input when supplied. */
  model?: SessionModel;
  /** Resolve a model reference into provider access info. */
  resolveModel: ModelTargetResolver;
  /** Project directory list; the first entry is primary. */
  projectDirs: readonly string[];
  /** Private directory of the current session. */
  sessionDir: string;
  projectId?: string;
  /** Owning Bot identifier. */
  botId?: string;
  /** Persistent workspace directory of the owning Bot. */
  botWorkspaceDir?: string;
  /** Built-in tool groups enabled for this Bot; defaults to all enabled. */
  enabledToolGroups?: Partial<BotToolGroups>;
  /** User-settings compaction overrides; thresholds resolve against model window. */
  compactionOverrides?: CompactionPolicyOverrides;
  /** Context windows for configured models, keyed by provider then model. */
  modelContextWindows?: ModelContextWindows;
  /** Wait limit for job tools; defaults to the tool's own limit. */
  jobTools?: JobToolOptions;
  /** Default IANA time zone for calendar rules; defaults to the host time zone. */
  timeZone?: string;
  /**
   * Execution environment for file tools and shell commands. Must be chosen by the
   * host: giving a default here would implicitly choose an adapter at assembly time,
   * against explicit selection (see docs/adr/0008).
   */
  sandbox: Sandbox;
  /**
   * Host tool-approval hook: decides deny / ask / allow per call arguments.
   *
   * Returns undefined when it has no opinion; then the policy answers by Tool class.
   * A Subagent inherits the composed function.
   */
  toolApprovalPattern?: ToolApprovalPattern;
  /**
   * Resolution from Tool name to Approval Class; defaults to the built-in table only.
   *
   * The host knows the annotations of its own Tools (MCP's readOnly / destructive), so
   * it injects this. Without it an MCP Tool falls to unknown, and the policy has no opinion.
   */
  resolveApprovalClass?: ApprovalClassResolver;
  /**
   * The Bot's own instructions, when it has custom ones.
   *
   * It is the base system prompt of a main session, and a built-in Subagent that
   * this session starts reads it after its own instructions, so the helper
   * follows the rules of the Bot that started it.
   */
  botInstructions?: string;
  /**
   * The custom Bots this session may start as Delegated Bots.
   *
   * The host resolves it from the Bot Delegation policy at run start, so the
   * prompt catalog, the `create-subagent` check, and the send-message revocation
   * check all read one list.
   */
  delegatableBots?: readonly DelegatableBot[];
  /**
   * The Bot management port, when this session may manage Bots.
   *
   * The host supplies it, so this package never reads the Bot store or decides
   * which fields are secret. Absent means the four Bot tools do not register.
   */
  bots?: BotToolsPort;
  /** The Automation management surface of the owning Bot; omitted means no Automation tools. */
  automations?: AutomationToolsPort;
  /** Host extensions registered after the built-in extensions. */
  extensions?: readonly Extension[];
}

/**
 * What kind of session an agent is assembled for.
 *
 * `subagent` is a Delegated Bot: the same composition, under a background
 * child's limits. It cannot delegate further, cannot ask the user anything, and
 * cannot name its own session.
 */
export type SessionAgentRole = "main" | "subagent";

export interface SessionAgentOptions extends SessionHostConfig {
  sessionId: string;
  /** Defaults to `main`; Subagents go through `createSubagent` instead. */
  name?: string;
  /**
   * A base prompt that replaces the Bot's instructions.
   *
   * Only a caller that assembles a session outside a Bot uses it; the host
   * passes the Bot's own instructions through `botInstructions` instead.
   */
  instructions?: string;
  /** Defaults to `main`. See {@link SessionAgentRole}. */
  role?: SessionAgentRole;
  store: AgentStore;
  session: AgentSession;
  /**
   * Runner-owned subagent factory.
   *
   * Required when the subagent tool group is enabled: a child run must register
   * in the same session event registry as its parent, and only the caller that
   * owns that registry can build the factory. `AgentRunner` supplies one; a
   * standalone caller uses `createSubagentFactory` with its own registry.
   */
  subagentFactory?: (agent: Agent) => Subagents;
  /** The notice writer this run may use; the runner builds it. */
  notices?: NoticeWriter;
  /** The session-level tracker for background extension work. */
  tasks?: TaskTracker;
  /** What this assembly is for; defaults to a full turn. */
  purpose?: SessionAssemblyPurpose;
  model: SessionModel;
  jobs?: JobRegistry;
  /** Timer store surface; omitted means timer tools do not register. */
  timers?: TimerStore;
  /** User steering signal; wait tools use it to end blocking early. */
  steering?: SteeringSignal;
  /**
   * The Approval Policy of the session; the default is `edit`.
   *
   * It decides only whether to ask: an ask for a change class, a refusal for a command.
   * The Sandbox decides feasibility.
   */
  approvalPolicy?: ApprovalPolicy;
  /** The channel's gate for this run's writes; see `AgentOptions.isCurrentRun`. */
  isCurrentRun?: (streamId: string) => boolean;
}

/**
 * 装配一个会话 agent。
 *
 * 这是 `packages/agent` 里唯一的组合根：宿主给输入，这里决定默认扩展、
 * `AgentContext` 和 `Agent` 的构造顺序。新增默认能力时改这个文件，不改
 * 服务端路由。
 */
export async function createSessionAgent(
  options: SessionAgentOptions
): Promise<Agent> {
  const role = options.role ?? "main";
  const isSubagent = role === "subagent";
  const toolGroups: BotToolGroups = {
    ...CUSTOM_BOT_TOOL_GROUPS,
    ...options.enabledToolGroups,
  };
  if (isSubagent) {
    // A background child cannot delegate again, and it has no queue that could
    // wake a timer: a timer here would fire into a session nothing may start.
    toolGroups.subagent = false;
    toolGroups.timers = false;
    // Bot management is the Operator's authority over other Bots. A child run
    // works on one brief, so it never changes the Bots themselves.
    toolGroups.bots = false;
    // An Automation is recurring work of a Bot. A child run works on one brief,
    // and it has no queue that could wake it later.
    toolGroups.automations = false;
  }
  const jobsEnabled = toolGroups.jobs && toolGroups.shell;
  const { subagentFactory } = options;
  const purpose = options.purpose ?? "turn";

  if (
    purpose === "turn" &&
    toolGroups.subagent &&
    subagentFactory === undefined
  ) {
    throw new Error(
      "createSessionAgent needs a subagentFactory when the subagent tool group is enabled; AgentRunner supplies one, or call createSubagentFactory with an explicit SessionEventRegistry."
    );
  }

  // 定时器的视图在这里绑死：会话 id 和起跑配置由装配处决定，工具拿不到它们，
  // 也就排不出属于别的会话、用别的模型的定时器。到期那次运行用的是**设定时器
  // 时**的模型——进程重启之后内存里没有别的来源（ADR 0016）。
  const timers =
    !toolGroups.timers || options.timers === undefined
      ? undefined
      : bindSessionTimers(options.timers, {
          sessionId: options.sessionId,
          payload: {
            model: options.model.ref,
            ...(options.model.effort === undefined
              ? {}
              : { modelEffort: options.model.effort }),
            ...(options.projectId === undefined
              ? {}
              : { projectId: options.projectId }),
          },
        });

  const context = new AgentContext({
    sessionId: options.sessionId,
    projectDirs: options.projectDirs,
    sessionDir: options.sessionDir,
    projectId: options.projectId,
    botId: options.botId,
    botWorkspaceDir: options.botWorkspaceDir,
    ...(options.botInstructions === undefined
      ? {}
      : { botInstructions: options.botInstructions }),
    delegatableBots: isSubagent ? [] : (options.delegatableBots ?? []),
    model: options.model.ref,
    modelEffort: options.model.effort,
    compactionOverrides: options.compactionOverrides,
    modelContextWindows: options.modelContextWindows,
    jobs: jobsEnabled ? options.jobs : undefined,
    timers,
    automations:
      toolGroups.automations && options.automations !== undefined
        ? options.automations
        : undefined,
    steering: options.steering,
    sandbox: options.sandbox,
  });

  const approvalPolicy = options.approvalPolicy ?? DEFAULT_APPROVAL_POLICY;

  const agent = new Agent({
    name: options.name ?? "main",
    approvalPolicy,
    sessionId: options.sessionId,
    context,
    session: options.session,
    store: options.store,
    model: options.model.ref,
    modelEffort: options.model.effort,
    resolveModel: options.resolveModel,
    ...(options.isCurrentRun === undefined
      ? {}
      : { isCurrentRun: options.isCurrentRun }),
    ...(options.notices === undefined ? {} : { notices: options.notices }),
    ...(options.tasks === undefined ? {} : { tasks: options.tasks }),
    ...(toolGroups.subagent && subagentFactory !== undefined
      ? { subagentFactory }
      : {}),
  });

  try {
    // The host rules and the policy combine into one approval function. An Extension no longer states approval.
    const approvalPattern = createToolApprovalPattern({
      host: options.toolApprovalPattern,
      policy: approvalPolicy,
      resolveClass: options.resolveApprovalClass ?? defaultResolveApprovalClass,
    });
    // A Subagent keeps the whole function: a call that needs approval parks the
    // child in `wait_review` until a person answers it from the parent session.
    agent.registerToolApprovalPattern(approvalPattern);

    if (purpose === "compaction") {
      await agent.registerExtension(
        new CompactionExtension({ id: "compaction" })
      );
    } else if (purpose === "memory-consolidation") {
      // The host supplies the Bot Memory extension, and nothing else joins it:
      // an offline pass has no shell, workspace, web, MCP, timer, or subagent.
    } else {
      await agent.registerExtension(
        new EnvironmentExtension({ id: "environment" })
      );
      // The rules come before the environment facts: how to work, then where.
      await agent.registerExtension(
        new CoreInstructionsExtension({ id: "core-instructions" })
      );
      await agent.registerExtension(
        new ApprovalPolicyExtension({ id: "approval", policy: approvalPolicy })
      );
      await agent.registerExtension(
        new CompactionExtension({ id: "compaction" })
      );
      if (!isSubagent) {
        await agent.registerExtension(new TitleExtension({ id: "title" }));
      }
      if (toolGroups.files) {
        await agent.registerExtension(new FileToolsExtension());
      }
      if (toolGroups.shell) {
        await agent.registerExtension(new ShellToolsExtension());
      }
      if (toolGroups.web) {
        await agent.registerExtension(new WebToolsExtension());
      }
      if (jobsEnabled) {
        await agent.registerExtension(
          new JobsToolsExtension({
            id: "jobs-tools",
            ...(options.jobTools === undefined
              ? {}
              : { toolOptions: options.jobTools }),
          })
        );
      }
      if (toolGroups.timers) {
        await agent.registerExtension(
          new TimersToolsExtension({ id: "timers-tools" })
        );
      }
      if (!isSubagent) {
        await agent.registerExtension(new QuestionnaireExtension());
      }
      if (toolGroups.subagent) {
        await agent.registerExtension(
          new SubagentExtension({
            id: "subagent",
            delegatableBots: options.delegatableBots ?? [],
          })
        );
      }
      if (toolGroups.bots && options.bots !== undefined) {
        await agent.registerExtension(
          new BotsToolsExtension({ id: "bots-tools", bots: options.bots })
        );
      }
      if (toolGroups.automations && options.automations !== undefined) {
        await agent.registerExtension(
          new AutomationsToolsExtension({ id: "automations-tools" })
        );
      }
      // Host extensions (MCP and others) register after this call, so
      // `entries` must read the live tool set, not a snapshot taken here.
      await agent.registerExtension(
        new ToolCatalogExtension({
          id: "tool-catalog",
          entries: () => catalogEntries(agent.tools, agent.toolExposure),
        })
      );
    }

    for (const extension of options.extensions ?? []) {
      await agent.registerExtension(extension);
    }
  } catch (error) {
    // 半成品 agent 不该留在内存里：已经注册的扩展在这里收掉。
    await agent.dispose();
    throw error;
  }

  if (isSubagent) {
    // The child reads the Subagent preamble, then the target Bot's own
    // instructions, then every extension section in its Subagent form. Composing
    // it here keeps the sections out of the child's inherited context: it starts
    // no children of its own.
    const base = joinBlocks([
      SUBAGENT_PREAMBLE_TEXT,
      options.instructions ?? options.botInstructions ?? "",
    ]);
    agent.instructions = renderSubagentInstructions(
      agent.context.instructionsSections,
      base,
      Object.keys(agent.tools)
    );
    agent.context.instructionsSections = [];
  } else {
    // An offline pass reads its own task prompt, not the rules of a turn: it
    // has none of the tools those rules speak about.
    agent.instructions =
      purpose === "memory-consolidation"
        ? (options.instructions ?? "")
        : (options.instructions ??
          options.botInstructions ??
          MAIN_INSTRUCTIONS);
  }

  return agent;
}
