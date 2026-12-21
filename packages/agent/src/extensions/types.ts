import type {
  AgentStepStatus,
  AssemblerModule,
  ExtensionPartFallback,
  JSONValue,
  StepMetadata,
  StepRequest,
} from "@workspace/agent-client";
import type {
  FinishReason,
  LanguageModelUsage,
  ProviderMetadata,
  Tool,
} from "ai";

import type { HookEventName, HookOptions, HooksMap } from "../hooks-manager";
import type { CallTargetResolver } from "../tools/execution";
import type { AgentToolSet, ToolExposure } from "../types";
import type { CapabilityToken, ToolEnvironment } from "./capabilities";

export interface ExtensionAgentInfo {
  name: string;
  sessionId: string;
  /** 项目目录列表，第一项是主目录：资源加载和工具都以它为基准。 */
  projectDirs: readonly string[];
  /** 当前会话的私有目录，存临时文件和 artifacts。 */
  sessionDir: string;
}

/**
 * One block of the system prompt.
 *
 * `render` returns this section's own text: no leading newline, and no sight of
 * the whole prompt. The writer joins the blocks and owns the separator between
 * them. Sections run in `priority` order (a lower number first) and then in
 * registration order. The return is synchronous: the prompt must be ready before
 * the model call.
 */
export interface InstructionsSection {
  /** Unique id; registering it twice throws. */
  id: string;
  /** Lower runs first. Defaults to 0. */
  priority?: number;
  /** Leave this section out of an upstream digest when its text differs for each session. */
  excludeFromPrefixDigest?: boolean;
  /** This section's text. An empty string means the section does not appear. */
  render(): string;
  /**
   * The text a subagent reads instead, when the section says something the
   * subagent cannot act on.
   *
   * A subagent re-renders every section of its parent, and some sections speak
   * about tools or ownership the subagent does not share; `tools` names the tools
   * it runs with, so the section can leave out what does not apply. Absent means
   * `render`. An empty string leaves the section out of the subagent prompt.
   */
  renderForSubagent?(tools: readonly string[]): string;
}

/** Handle returned when an extension opens a declarative content part. */
export interface ExtensionPartHandle {
  readonly id: string;
  update(patch: {
    data: JSONValue;
    fallback?: ExtensionPartFallback;
    visibility?: "visible" | "silent";
  }): Promise<void>;
  end(final?: {
    data?: JSONValue;
    fallback?: ExtensionPartFallback;
  }): Promise<void>;
  retract(): Promise<void>;
}

/** Handle returned when an extension opens an auxiliary `extension` step. */
export interface ExtensionStepHandle {
  readonly stepId: string;
  openPart(input: {
    id?: string;
    kind: string;
    version: number;
    visibility: "visible" | "silent";
    data: JSONValue;
    fallback?: ExtensionPartFallback;
    state?: "streaming" | "done";
    onInterrupt?: "done" | "retract";
  }): Promise<ExtensionPartHandle>;
  finish(
    input: AgentStepStatus & {
      usage?: LanguageModelUsage;
      finishReason?: FinishReason;
      rawFinishReason?: string;
      providerMetadata?: ProviderMetadata;
      metadata?: StepMetadata;
    }
  ): Promise<void>;
}

/** Controlled stream facade bound to the registering extension's `pluginId`. */
export interface ExtensionStreamAPI {
  signal(kind: string, payload: JSONValue): void;
  openPart(input: {
    turnId: string;
    stepId: string;
    id?: string;
    kind: string;
    version: number;
    visibility: "visible" | "silent";
    data: JSONValue;
    fallback?: ExtensionPartFallback;
    state?: "streaming" | "done";
    onInterrupt?: "done" | "retract";
  }): Promise<ExtensionPartHandle>;
  beginStep(input: {
    turnId: string;
    stepId?: string;
    kind: string;
    request?: StepRequest;
  }): Promise<ExtensionStepHandle>;
}

/**
 * What an extension can do in `init`.
 *
 * Tools, hooks, and instructions sections take effect at once. Resources such as
 * skills and context files are loaded by the extension itself and kept on the
 * instance: the Agent does not need their types, only the sections to concatenate
 * in order ({@link InstructionsSection}).
 *
 * The approval stance of a tool (deny / ask / allow) is decided only through
 * `pre_tool_call`; an extension does not keep an approval list and does not ask
 * about a tool name.
 */
export interface ExtensionAPI {
  readonly agent: Readonly<ExtensionAgentInfo>;
  /** 工具构造需要的路径与会话身份。 */
  readonly environment: Readonly<ToolEnvironment>;

  /**
   * 注册一个工具。
   *
   * `exposure` 缺省是 `direct`：工具随每一步请求声明给模型。写 `deferred`
   * 时工具仍然注册、仍然可以被调用，只是不进声明集，模型要先在工具目录里
   * 搜到它。
   *
   * `resolveCall` 让这个工具成为一个转调入口：模型调用它时，执行层先用它
   * 算出真正要跑的调用。解析函数跟着工具注册走，不放进 capability——子会话
   * 复制工具集但不跑扩展，只有挂在工具上的东西才活得下来。
   */
  tool(
    name: string,
    tool: Tool,
    options?: {
      override?: boolean;
      exposure?: ToolExposure;
      resolveCall?: CallTargetResolver;
      dynamic?: boolean;
      pluginId?: string;
    }
  ): void;

  /** Controlled stream API with `pluginId` locked to this extension. */
  readonly stream: ExtensionStreamAPI;

  /**
   * 读取一个 capability。
   *
   * 工具需要的历史、子会话入口这类服务由内核提供；缺失时直接抛错，而不是
   * 让扩展拿到 undefined 之后在调用点失败。
   */
  use<T>(token: CapabilityToken<T>): T;

  /**
   * 读取一个可能没有被提供的 capability。
   *
   * 工具目录问的是「哪些服务器的工具不在里面」，而只有 MCP 扩展会回答：
   * 没有提供者时那是「没有 MCP」，不是错误。
   */
  optional<T>(token: CapabilityToken<T>): T | undefined;

  /**
   * 提供一个 capability。
   *
   * 同一个 id 只能有一个提供者；传 `override` 可以接替前面的提供者（例如
   * 宿主用自己的压缩策略换掉默认的）。
   */
  provide<T>(
    token: CapabilityToken<T>,
    value: T,
    options?: { override?: boolean }
  ): void;

  instructionsSection(section: InstructionsSection): void;

  /**
   * Hash of every instructions section registered so far, rendered in order.
   *
   * Memory reads this during `init`, before registering its own section, to
   * detect upstream prompt changes without re-listing those inputs by hand.
   */
  instructionsDigest(): string;

  on<K extends HookEventName>(
    name: K,
    handler: HooksMap[K],
    options?: HookOptions
  ): void;

  /**
   * Legacy assembler hook; prefer `api.stream` with declarative
   * `AgentExtensionPart`.
   */
  assembler(module: AssemblerModule<AgentToolSet>): void;
}

export interface ExtensionOptions {
  /** 唯一标识。重复注册会抛错，替换前先 dispose。 */
  id: string;
  name?: string;
  version?: string;
}

/**
 * 扩展基类。
 *
 * 子类在 `init` 里注册自己的贡献，并把加载到的资源保存在实例上；`dispose`
 * 只负责管理器管不到的外部资源（定时器、文件监听等），工具、hook 和提示
 * 片段会被管理器自动移除。
 */
export abstract class Extension {
  readonly id: string;
  readonly name?: string;
  readonly version?: string;

  constructor(options: ExtensionOptions) {
    this.id = options.id;
    this.name = options.name;
    this.version = options.version;
  }

  /** 注册期间调用；抛错时已经产生的贡献会被回滚。 */
  // oxlint-disable-next-line eslint/no-empty-function -- 默认不贡献任何东西
  init(_api: ExtensionAPI): void | Promise<void> {}

  /** 卸载时调用。 */
  // oxlint-disable-next-line eslint/no-empty-function -- 子类按需清理
  dispose(): void | Promise<void> {}
}
