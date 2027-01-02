import type {
  AgentStreamEvent,
  AgentTurn,
  ApprovalPolicy,
  AutomationOutputMode,
  CreateBotToolInput,
  CreateBotToolMetadata,
  GetBotToolMetadata,
  InterruptReason,
  JSONValue,
  ListBotsToolMetadata,
  RecurrenceDraft,
  RecurrenceRule,
  SubagentDeliverableSummary,
  SubagentDelegateBot,
  UpdateBotToolInput,
  UpdateBotToolMetadata,
} from "@workspace/agent-client";
import type { Sandbox } from "@workspace/sandbox";
import type { ModelRef } from "@workspace/shared/model";

import type { DeliverableStorePort } from "../deliverables";
import type { HooksManager } from "../hooks-manager";
import type { NoticeWriter } from "../inbox/notice-writer";
import type { SteeringSignal } from "../inbox/steering";
import type { JobRegistry } from "../jobs/registry";
import type { CompactionStrategy } from "../kernel/compaction-strategy";
import type { ModelGateway } from "../kernel/model-gateway";
import type { RunGuardFactory } from "../kernel/run-guard";
import type { AgentStore, SessionKind } from "../storage";
import type { SubagentDefinition } from "../subagent/definitions";
import type { SessionTimers } from "../timers/types";
import type { TraceRecorder } from "../trace";
import type { AgentToolSet } from "../types";
import type { ExtensionTaskScope } from "./lifecycle";

/**
 * 工具构造时需要知道的环境。
 *
 * 它只描述“在哪里工作”：路径、会话身份、后台任务注册表和沙箱。它不包含会话
 * 历史、存储和 provider。扩展拿到的是这份视图，拿不到完整的 `AgentContext`。
 */
export interface ToolEnvironment {
  readonly sessionId: string;
  readonly projectDirs: readonly string[];
  /** 主目录，即 `projectDirs[0]`。相对路径以它为基准。 */
  readonly primaryProjectDir: string;
  /** 当前会话的私有目录，存临时文件和 artifacts。 */
  readonly sessionDir: string;
  readonly projectId?: string;
  readonly computerId?: string;
  readonly botId?: string;
  /** Persistent workspace directory of the owning Bot. */
  readonly botWorkspaceDir?: string;
  /**
   * The Model of this run, and its effort.
   *
   * A tool that writes a deferred task needs a model to start it later, and the
   * session's own choice is the best default the run has.
   */
  readonly model?: ModelRef;
  readonly modelEffort?: string;
  /** 后台任务注册表；省略时后台执行和任务控制工具都不可用。 */
  readonly jobs?: JobRegistry;
  /**
   * 绑到当前会话上的定时器视图；省略时定时器工具不注册。
   *
   * 子会话没有自己的视图，但它继承父会话的工具集，工具闭包里绑的是父的那份：
   * 子会话排的定时器属于父会话，到点在父会话触发（和后台任务同一条规矩）。
   */
  readonly timers?: SessionTimers;
  /** 用户插话信号；省略时等待只能靠中止或超时结束。 */
  readonly steering?: SteeringSignal;
  /**
   * The media kinds the current model route accepts, as the settings schema spells
   * them. A tool that produces content of another kind must refuse and say so.
   */
  readonly inputKinds?: readonly string[];
  /**
   * The Automation management surface; omitted means the tools do not register.
   *
   * The host owns the Automation store, the Bot boundary, and the recurrence
   * arithmetic. The port is where the two meet.
   */
  readonly automations?: AutomationToolsPort;
  /** Host-owned Deliverable store port; omitted means `present-deliverable` does not register. */
  readonly deliverables?: DeliverableStorePort;
  /** Session id whose directory holds stored Deliverable digest objects. */
  readonly blobOwnerSessionId?: string;
  /** Whether the running session is a Subagent child. */
  readonly isSubagent?: boolean;
  /** Session kind (`main`, `subagent`, `side`, `automation`). */
  readonly sessionKind?: SessionKind;
  /** 工具读写文件和运行命令的环境。 */
  readonly sandbox: Sandbox;
}

/** 只读的会话 transcript。工具读它来找到自己的调用和结果。 */
export interface TranscriptReader {
  turns(): readonly AgentTurn<AgentToolSet>[];
}

/** One subagent, as `list-agents` reports it. */
export interface SubagentSummary {
  readonly name: string;
  readonly sessionId: string;
  /** The custom Bot that ran it, when it ran as a Delegated Bot. */
  readonly delegateBot?: SubagentDelegateBot;
  /**
   * What kind of thing the name reaches.
   *
   * It is a constant today, and it is here so the shape does not change when a
   * session can also reach a bot or a team by name: a reader picks a row by its
   * kind, not by which tool listed it.
   */
  readonly kind: "subagent";
  readonly subagentType: string;
  /** The session status word: running, idle, done, error, canceled, or wait_review. */
  readonly status: string;
  /** How long the current run has been going. Absent when it is not running. */
  readonly runningMs?: number;
}

export interface SubagentListResult {
  readonly running: number;
  readonly limit: number;
  readonly subagents: readonly SubagentSummary[];
}

export interface SubagentCreateRequest {
  /** A built-in Subagent type; absent when the call names a Bot instead. */
  readonly definition?: SubagentDefinition;
  /** An authorized custom Bot to run as a Delegated Bot. */
  readonly botId?: string;
  readonly prompt: string;
  readonly description: string;
  /** The parent tool call that made it; the same call re-run finds the same child. */
  readonly toolCallId: string;
}

export interface SubagentCreated {
  /** The name the parent session reaches it by; null only for a row older than names. */
  readonly name: string | null;
  readonly sessionId: string;
  /** The custom Bot that ran it, when the call named one. */
  readonly delegateBot?: {
    id: string;
    name: string;
    avatarPath: string | null;
  };
}

/**
 * How a handoff reached its subagent: it started a run now, or queued behind one.
 *
 * "Handoff" is the inbound side — a sentence put into a model loop. "Delivery"
 * is the outbound side, and it belongs to the completion notice below.
 */
export type SubagentHandoff = "started" | "queued";

/**
 * What one stop did.
 *
 * `dropped` counts the items the stopped run never read. They go with it: the
 * turn that would have read them is the one that was stopped. The parent is told
 * the number so it does not keep waiting for an answer to a sentence that no
 * longer exists anywhere.
 */
export interface SubagentStopped {
  /** Whether a live run was stopped. A subagent that already finished was not. */
  readonly stopped: boolean;
  readonly dropped: number;
}

/** A settled subagent, in the terms its parent is told about it. */
export interface SubagentSettlement {
  readonly parentSessionId: string;
  readonly sessionId: string;
  readonly name: string;
  readonly subagentType: string;
  /** The custom Bot that ran it; a built-in Subagent leaves it out. */
  readonly delegateBot?: Pick<SubagentDelegateBot, "id" | "name">;
  readonly status: string;
  readonly report: string;
  /** Run Guard reason when the child settled as `interrupted`. */
  readonly interruptReason?: InterruptReason;
  /** Human-readable Run Guard detail when the child settled as `interrupted`. */
  readonly interruptDetail?: string;
  /** Items the run never read; they were thrown away with it. Zero means none. */
  readonly dropped: number;
  /**
   * What tells one settlement of a child from the next.
   *
   * The notice is filed under it, so two settlements of the same child both
   * arrive; without it the second is dropped as a duplicate of the first while
   * the first is still unread.
   */
  readonly runKey?: string;
  /** Structured summary of Deliverables submitted by this Subagent run. */
  readonly deliverables?: readonly SubagentDeliverableSummary[];
}

/**
 * The delegation surface one session offers to its own tools.
 *
 * Every method is scoped to the session that provides it: a name reaches a child
 * of that session and no other.
 */
export interface Subagents {
  create(request: SubagentCreateRequest): Promise<SubagentCreated>;
  list(): Promise<SubagentListResult>;
  handoff(request: {
    name: string;
    text: string;
    /** Stable per tool call: a retried call writes one message, not two. */
    dedupeKey: string;
  }): Promise<SubagentHandoff>;
  stop(request: { name: string }): Promise<SubagentStopped>;
}

/**
 * The Bot management surface the host gives one session.
 *
 * This package owns the tools and their shape; the host owns the Bot store, the
 * secret rules, and the reference checks. The port is how the two meet: it is
 * the one place that decides what a Bot call may change.
 */
export interface BotToolsPort {
  list(request: { includeOptions: boolean }): Promise<ListBotsToolMetadata>;
  get(request: { botId: string }): Promise<GetBotToolMetadata>;
  create(
    request: CreateBotToolInput,
    context: BotToolsCallContext
  ): Promise<CreateBotToolMetadata>;
  update(
    request: UpdateBotToolInput,
    context: BotToolsCallContext
  ): Promise<UpdateBotToolMetadata>;
}

/** What the host knows about the call that a Bot rule depends on. */
export interface BotToolsCallContext {
  /** The Approval Policy of the session in force when the tool runs. */
  readonly approvalPolicy: ApprovalPolicy;
}

/** One Automation as the management tools report it. */
export type AutomationToolSummary = {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
  readonly projectId: string | null;
  readonly computerId: string | null;
  readonly outputMode: AutomationOutputMode;
  readonly recurrence: RecurrenceRule;
  readonly startsAt: number | null;
  readonly endsAt: number | null;
  readonly enabled: boolean;
  /** The next scheduled firing. */
  readonly dueAt: number;
};

/** The fields `automation-create` may set. */
export type AutomationCreateRequest = {
  readonly prompt: string;
  readonly name?: string;
  readonly projectId?: string;
  readonly computerId?: string;
  readonly model?: { readonly providerId: string; readonly modelId: string };
  readonly modelEffort?: string;
  readonly approvalPolicy?: ApprovalPolicy;
  readonly outputMode?: AutomationOutputMode;
  readonly recurrence: RecurrenceDraft;
  readonly startsAt?: number | null;
  readonly endsAt?: number | null;
};

/**
 * The fields `automation-update` may change.
 *
 * An absent field is unchanged; a `null` clears a nullable one. Every field is
 * writable, because an Automation that cannot be adjusted forces a recreate.
 */
export type AutomationUpdateRequest = {
  readonly automationId: string;
  readonly prompt?: string;
  readonly name?: string | null;
  readonly projectId?: string | null;
  readonly computerId?: string | null;
  readonly model?: {
    readonly providerId: string;
    readonly modelId: string;
  } | null;
  readonly modelEffort?: string | null;
  readonly approvalPolicy?: ApprovalPolicy;
  readonly outputMode?: AutomationOutputMode;
  readonly recurrence?: RecurrenceDraft;
  readonly startsAt?: number | null;
  readonly endsAt?: number | null;
  readonly enabled?: boolean;
};

/** What the host knows about the call that scopes an Automation tool. */
export type AutomationToolsCallContext = {
  /** The session the tool runs in; recorded as provenance on a create. */
  readonly sessionId: string;
  /** The Bot that owns the call; every tool is scoped to it. */
  readonly botId: string;
  /** Effective Approval Policy of the calling session. */
  readonly approvalPolicy: ApprovalPolicy;
};

/**
 * The Automation management surface of the host.
 *
 * The tools are Bot-scoped, not session-scoped: `sourceSessionId` is provenance,
 * and deleting that chat must not delete the Automation.
 */
export interface AutomationToolsPort {
  list(request: { botId: string }): Promise<AutomationToolSummary[]>;
  create(
    request: AutomationCreateRequest,
    context: AutomationToolsCallContext
  ): Promise<AutomationToolSummary>;
  update(
    request: AutomationUpdateRequest,
    context: AutomationToolsCallContext
  ): Promise<AutomationToolSummary>;
  delete(request: { botId: string; automationId: string }): Promise<boolean>;
}

/**
 * 一个装配时没就绪的服务器，以及模型搜不到它工具的原因。
 *
 * 「这台服务器上真的没有那个工具」和「这台服务器没连上」是两件事，搜索
 * 结果必须分开说，否则模型会换个词继续搜一个根本搜不到的服务器。
 */
export type CatalogUnavailable = {
  server: string;
  /** 给模型看的原因短语，例如 `needs authorization`。 */
  reason: string;
};

/** Delivery options for transient extension signals. */
export interface ExtensionSignalOptions {
  /**
   * Retain the latest payload for `(pluginId, kind)` while the current Run is
   * live so late or reconnecting subscribers catch up without event-log storage.
   */
  readonly retainForRun?: boolean;
}

/** Publishes transient extension signals onto the session stream without persistence. */
export interface ExtensionSignalBroadcaster {
  broadcast(
    pluginId: string,
    kind: string,
    payload: JSONValue,
    options?: ExtensionSignalOptions
  ): void;
  /** Whether at least one live subscriber is currently attached to this session. */
  hasSubscribers?(): boolean;
}

/**
 * 往当前流写协议事件。
 *
 * 没有正在运行的流时写入被丢弃：后台任务（标题、摘要）可能在流关闭后才
 * 结束，那时事件已经没有读者。
 */
export interface EventWriter {
  write(event: AgentStreamEvent<AgentToolSet>): Promise<void>;
}

/**
 * 一个带类型的 capability 名。
 *
 * 运行时只读 `id`；`__type` 只参与类型推断，让 `use` 和 `provide` 对得上。
 */
export interface CapabilityToken<T> {
  readonly id: string;
  readonly __type?: T;
}

export function capability<T>(id: string): CapabilityToken<T> {
  return { id };
}

export const Capabilities = {
  transcript: capability<TranscriptReader>("transcript"),
  subagents: capability<Subagents>("subagents"),
  /**
   * The one way anything settles in the background and tells a session about it.
   *
   * An extension that finishes work later reaches its session through this,
   * instead of being handed a port from outside.
   */
  notices: capability<NoticeWriter>("notices"),
  /** 模型调用的端口，供扩展发起自己的模型调用。 */
  model: capability<ModelGateway>("model"),
  /** 会话存储，供扩展读写自己负责的行。 */
  store: capability<AgentStore>("store"),
  /** 当前流的写入口。 */
  events: capability<EventWriter>("events"),
  /** Transient signal broadcaster for extension updates that do not persist. */
  signals: capability<ExtensionSignalBroadcaster>("signals"),
  /** hook 总线；扩展既能监听，也能发出自己的事件。 */
  hooks: capability<HooksManager>("hooks"),
  /**
   * The tracker for work an extension starts in the background.
   *
   * A task the scope spawns holds the assembly generation open, so the
   * extensions and their hooks live until the task settles. It is absent only
   * in a minimal test stub that builds an agent without a runner.
   */
  tasks: capability<ExtensionTaskScope>("tasks"),
  /** 当前回合的取消信号；空闲时返回 undefined。 */
  abortSignal: capability<() => AbortSignal | undefined>("abortSignal"),
  /** The Approval Policy in force, read at the moment a step or fact needs it. */
  approvalPolicy: capability<() => ApprovalPolicy>("approvalPolicy"),
  /** 上下文压缩策略；没有提供者时压缩不可用。 */
  compaction: capability<CompactionStrategy>("compaction"),
  /** Optional Run Guard factory overriding the kernel default (ADR-0092). */
  runGuard: capability<RunGuardFactory>("runGuard"),
  /** Optional per-session trace recorder for sidecar extensions (ADR-0096). */
  trace: capability<TraceRecorder>("trace"),
  /**
   * 工具目录里搜不到的服务器。
   *
   * 只有 MCP 扩展会提供它；没有 MCP 的会话不存在这个能力，所以读的人是
   * 用 `optional` 问，而不是 `use`。
   */
  catalogUnavailable:
    capability<() => readonly CatalogUnavailable[]>("catalogUnavailable"),
} as const;
