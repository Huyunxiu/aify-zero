import type {
  AgentStreamEvent,
  ResolvedRunGuardConfig,
} from "@workspace/agent-client";
import type { Sandbox } from "@workspace/sandbox";
import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";

import type {
  CompactionPolicyOverrides,
  ResolvedCompactionPolicy,
  SummarizeFn,
} from "./compaction/types";
import type { DeliverableStorePort } from "./deliverables";
import type { AutomationToolsPort } from "./extensions/capabilities";
import type { InstructionsSection } from "./extensions/types";
import type { SteeringSignal } from "./inbox/steering";
import type { JobRegistry } from "./jobs/registry";
import type { SessionKind } from "./storage/types";
import type { DelegatableBot } from "./subagent/delegation";
import type { SessionTimers } from "./timers/types";
import type { TraceRecorder } from "./trace";
import type { AgentToolSet } from "./types";

/** 供应商 id → 模型 id → 上下文窗口。不拼字符串：模型 id 可以自带 `/`。 */
export type ModelContextWindows = Readonly<
  Record<string, Readonly<Record<string, number>>>
>;

export interface AgentStreamEventController {
  /**
   * Appends a data stream part to the stream.
   */
  write(data: AgentStreamEvent<AgentToolSet>): Promise<void>;
  close(): void;
  /**
   * Error handler that is used by the data stream controller.
   * This is intended for forwarding when merging streams
   * to prevent duplicated error masking.
   */
  error: (error: unknown) => void;
}

export type AgentContextOptions = {
  model: ModelRef;
  modelEffort?: ModelEffort;
  /**
   * 当前会话 id。后台任务的归属、以及取消和执行器回写都以它为界。
   */
  sessionId: string;
  /**
   * agent 可以读写代码的项目目录，至少一项。
   *
   * 第一项是主目录（primary）：工具的相对路径和资源加载都以它为基准。其余
   * 目录只是额外可访问的根，模型访问它们时必须用绝对路径。
   */
  projectDirs: readonly string[];
  /**
   * agent 自己的会话目录，存临时文件和 artifacts。和项目目录的区别是
   * 生命周期：它属于当前 session，会话结束即可清理，不会被用户提交。
   */
  sessionDir: string;
  /**
   * 当前会话所属的项目 id。宿主从请求里拿到后传进来，写会话行时用它归类；
   * 没有项目归属的调用方可以省略。
   */
  projectId?: string;
  /** Target Computer locked onto this session. */
  computerId?: string;
  /** Owning Bot identifier for this session. */
  botId?: string;
  /** Persistent workspace directory of the owning Bot. */
  botWorkspaceDir?: string;
  /**
   * The Bot's own instructions, when it has custom ones.
   *
   * A built-in Subagent reads them after its own instructions, so a helper that
   * a specialized Bot starts follows the rules of the Bot that started it.
   */
  botInstructions?: string;
  /**
   * The custom Bots this session may start as Delegated Bots.
   *
   * A Delegated Bot child carries none: nested delegation is impossible.
   */
  delegatableBots?: readonly DelegatableBot[];
  /**
   * The instructions sections registered at assembly. A subagent inherits them,
   * so the main session and the child read the same set.
   */
  instructionsSections?: readonly InstructionsSection[];
  /**
   * 宿主根据模型窗口和用户设置解析出的上下文压缩策略。测试和不需要压缩的
   * 嵌入调用方可以不传。
   */
  compaction?: ResolvedCompactionPolicy;
  /**
   * 用户设置里的压缩开关。内核把它连同模型窗口一起交给压缩策略，由策略
   * 算出阈值；宿主要在单个会话上钉死策略时才用上面的 `compaction`。
   */
  compactionOverrides?: CompactionPolicyOverrides;
  /**
   * 覆盖默认摘要器；测试在这里注入假实现。
   */
  summarize?: SummarizeFn;
  /**
   * 每个已配置模型的上下文窗口，按供应商和模型两级索引。子 agent 跑在自己的
   * 模型上，从这里解析自己的窗口。
   */
  modelContextWindows?: ModelContextWindows;
  /**
   * 后台任务注册表。任务要比启动它的那次请求活得久，所以它由宿主创建并
   * 传给每个会话上下文；省略时 `bash` 等工具不提供后台执行，也不注册任务
   * 控制工具。
   */
  jobs?: JobRegistry;
  /** 用户插话信号；等待任务的工具用它提前结束阻塞。 */
  steering?: SteeringSignal;
  /**
   * 绑到这个会话上的定时器视图，会话身份和起跑配置已经绑好。装配处建它；
   * 省略时定时器工具不注册，会话也排不了定时器。
   */
  timers?: SessionTimers;
  /**
   * The Automation management surface of this run's Bot.
   *
   * It is a Bot surface, not a session one: a tool manages the Bot's
   * Automations from any chat. Omitted means the tools do not register.
   */
  automations?: AutomationToolsPort;
  /** Host-owned Deliverable store port for presenting static session outputs. */
  deliverables?: DeliverableStorePort;
  /** Session id whose directory owns stored Deliverable objects (`sessionId` when unset). */
  blobOwnerSessionId?: string;
  /** Whether this context belongs to a child Subagent session. */
  isSubagent?: boolean;
  /** Session kind (`main`, `subagent`, `side`, `automation`). */
  sessionKind?: SessionKind;
  /** Resolved Run Guard budget and safety fuse for this session. */
  runGuard?: ResolvedRunGuardConfig;
  /** Resolved Run Guard budget inherited by built-in Subagents started by this session. */
  subagentRunGuard?: ResolvedRunGuardConfig;
  /** Optional per-session trace recorder emitting live and settled spans. */
  trace?: TraceRecorder;
  controller?: AgentStreamEventController;
  /**
   * 工具在其中读写文件和运行命令的环境。工具只认这个面，不认具体实现；
   * 省略时装配处给一个本机沙箱。
   */
  sandbox: Sandbox;
};
export class AgentContext {
  model: ModelRef;
  modelEffort?: ModelEffort;
  projectDirs: readonly string[];
  /** 主目录，即 `projectDirs[0]`。构造时保证存在。 */
  readonly primaryProjectDir: string;
  sessionId: string;
  sessionDir: string;
  projectId?: string;
  computerId?: string;
  botId?: string;
  botWorkspaceDir?: string;
  botInstructions?: string;
  delegatableBots: readonly DelegatableBot[];
  instructionsSections: readonly InstructionsSection[];
  compaction?: ResolvedCompactionPolicy;
  compactionOverrides?: CompactionPolicyOverrides;
  summarize?: SummarizeFn;
  modelContextWindows?: ModelContextWindows;
  /** The Agent that owns this context sets it; its `abort()` triggers it. */
  abortSignal?: AbortSignal;
  jobs?: JobRegistry;
  /** 用户插话信号；等待任务的工具用它提前结束阻塞。 */
  steering?: SteeringSignal;
  timers?: SessionTimers;
  /**
   * The Automation management surface of this run's Bot.
   *
   * It is a Bot surface, not a session one: a tool manages the Bot's
   * Automations from any chat. Omitted means the tools do not register.
   */
  automations?: AutomationToolsPort;
  deliverables?: DeliverableStorePort;
  blobOwnerSessionId?: string;
  isSubagent?: boolean;
  sessionKind: SessionKind;
  runGuard?: ResolvedRunGuardConfig;
  subagentRunGuard?: ResolvedRunGuardConfig;
  trace?: TraceRecorder;
  currentTurnId?: string;
  currentStepId?: string;
  controller?: AgentStreamEventController;
  /** 工具读写文件和运行命令的环境；会话内不变。 */
  readonly sandbox: Sandbox;

  constructor(options: AgentContextOptions) {
    // 主目录是数组的约定，不是独立字段：这里拆出来让类型收窄，避免每个
    // 消费点都对 `projectDirs[0]` 做一次 undefined 判断。
    const [primaryProjectDir, ...otherProjectDirs] = options.projectDirs;
    if (!primaryProjectDir) {
      throw new Error("AgentContext requires at least one project directory");
    }
    this.model = options.model;
    this.modelEffort = options.modelEffort;
    this.projectDirs = [primaryProjectDir, ...otherProjectDirs];
    this.primaryProjectDir = primaryProjectDir;
    this.sessionId = options.sessionId;
    this.sessionDir = options.sessionDir;
    this.projectId = options.projectId;
    this.computerId = options.computerId;
    this.botId = options.botId;
    this.botWorkspaceDir = options.botWorkspaceDir;
    this.botInstructions = options.botInstructions;
    this.delegatableBots = options.delegatableBots ?? [];
    this.instructionsSections = options.instructionsSections ?? [];
    this.compaction = options.compaction;
    this.compactionOverrides = options.compactionOverrides;
    this.summarize = options.summarize;
    this.modelContextWindows = options.modelContextWindows;
    this.jobs = options.jobs;
    this.steering = options.steering;
    this.timers = options.timers;
    this.automations = options.automations;
    this.deliverables = options.deliverables;
    this.blobOwnerSessionId = options.blobOwnerSessionId;
    this.isSubagent = options.isSubagent;
    this.sessionKind =
      options.sessionKind ?? (options.isSubagent ? "subagent" : "main");
    this.runGuard = options.runGuard;
    this.subagentRunGuard = options.subagentRunGuard;
    this.trace = options.trace;
    this.controller = options.controller;
    this.sandbox = options.sandbox;
  }
  [x: string]: unknown;
}
