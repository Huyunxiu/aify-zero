import { mergeExtensionBags } from "@workspace/agent-client";
import type {
  AgentStep,
  ApprovalPolicy,
  ApprovalRequestDescriptor,
  CompactionRecord,
  CompactionTrigger,
  ExtensionBag,
  JSONObject,
} from "@workspace/agent-client";
import type { ModelRef } from "@workspace/shared/model";
import type {
  FinishReason,
  LanguageModelUsage,
  ModelMessage,
  ToolSet,
} from "ai";

import type { SessionEndStatus, SessionKind } from "./storage/types";

/**
 * 传给 hook 处理器的第二个参数。它属于插件系统而不是 Agent：故意保持独立
 * 类型（永远不是 `AgentContext`），由拥有 hooks 的宿主在 emit 时传入。
 */
export type HookContext = {};

export type TurnStartEvent = {
  sessionId: string;
  name: string;
  /** 项目目录列表，第一项是主目录。 */
  projectDirs: readonly string[];
  sessionDir: string;
  /** 请求为这个 turn 选择的模型；补丁可以覆盖它。 */
  model: ModelRef;
};

/**
 * turn 已经落库、`turn.start` 已经写出。
 *
 * 它比 `turn_start` 晚一步：那时还只有请求，这里已经有 turn id 和一行
 * streaming 记录。后台任务（标题生成）从这里开始，因为它们的协议事件要挂在
 * 这个 turn 上。
 */
export type TurnCreatedEvent = {
  sessionId: string;
  turnId: string;
  /** 这个 turn 的模型；`turn_start` 的补丁已经生效。 */
  model: ModelRef;
};

export type SessionStartHookEvent = {
  sessionId: string;
  sessionKind: SessionKind;
  approvalPolicy: ApprovalPolicy;
  projectDir: string;
  isPostCompaction: boolean;
};

export type SessionStartHookResult = {
  additionalContext?: string;
};

export type UserPromptHookEvent = {
  sessionId: string;
  sessionKind: SessionKind;
  approvalPolicy: ApprovalPolicy;
  projectDir: string;
  turnId: string;
  userPrompt: string;
};

export type UserPromptHookResult = {
  decision?: "continue" | "deny";
  reason?: string;
  additionalContext?: string;
};

export type TurnEndEvent = {
  sessionId: string;
  status?: SessionEndStatus;
  userText?: string;
  assistantText?: string;
};

/**
 * 一步开始。步骤是 turn 中的一次模型调用，也可能是压缩或标题生成这类
 * 内部步骤；`stepType` 说明是哪一种。
 */
export type StepStartEvent = {
  sessionId: string;
  turnId: string;
  stepId: string;
  stepType: AgentStep<ToolSet>["type"];
  /** 这一步默认使用的模型；补丁可以覆盖它。 */
  model: ModelRef;
  /**
   * 这一步是第几次重试，从 1 起。第一次请求没有这个字段。
   *
   * 重试是一步，所以钩子照常收到一次 `step_start`；这个字段说明它不是第一
   * 次发同一个请求。
   */
  retryIndex?: number;
};

/**
 * 一步结束。被中止或失败的步骤同样会走到这里，分别以 `aborted`、`error`
 * 收尾，而不会只留下一个 `step_start`。
 */
export type StepEndEvent = StepStartEvent & {
  status: "done" | "error" | "aborted";
  /** 步骤的用量，`done` 时才存在。 */
  usage?: LanguageModelUsage;
  finishReason?: FinishReason;
};

/**
 * 一个字段的补丁：新值，或把当前值映射成新值的函数。
 */
export type PatchValue<T> = T | ((current: T) => T);

/**
 * 一组字段补丁。新增字段只要扩展 `T`，合并函数不需要改。
 */
export type Patch<T> = {
  [K in keyof T]?: PatchValue<T[K]>;
};

export type PatchRule = {
  /** 空字符串视为无意见，不覆盖。只对 string 字段生效。 */
  skipBlank?: boolean;
};

export type PatchRules<T> = {
  [K in keyof T]?: PatchRule;
};

/**
 * turn / step 调用模型时的运行时设置。新增字段时同步扩展这里和 Agent 的
 * `#runtimeSettings()`，合并逻辑不需要改。
 */
export type RuntimeSettings = {
  model: ModelRef;
  instructions: string;
};

/**
 * `turn_start` / `step_start` 处理器能改什么。
 *
 * The system prompt is not here. It is assembled from instructions sections when
 * the turn starts, and it has one writer; a patch that could replace it would
 * delete the environment, the project instructions, and every section without
 * saying so (see `docs/adr/0028`). A patch changes the call, not the prompt.
 */
export type RuntimeSettingsPatch = {
  model?: PatchValue<ModelRef>;
};

export type TitleGeneratedEvent = {
  sessionId: string;
  title: string;
};

/** 一次压缩即将调用摘要器。 */
export type CompactionStartEvent = {
  sessionId: string;
  trigger: CompactionTrigger;
};

/** 一次压缩已提交；记录描述了它替换了什么、代价如何。 */
export type CompactionEndEvent = {
  sessionId: string;
  record: CompactionRecord;
};

/**
 * One tool call, about to run. Shared by the `pre_tool_call` and
 * `post_tool_call` events: the fields describing the call are the same either
 * way, and only the outcome of having run it differs.
 */
export type ToolCallHookEvent = {
  sessionId: string;
  turnId: string;
  stepId: string;
  toolCallId: string;
  toolName: string;
  /**
   * The input the tool is called with. `post_tool_call` reports the input that
   * was actually executed, which a `pre_tool_call` handler may have rewritten.
   */
  input: unknown;
  /**
   * The messages that prompted the call — the system prompt and this step's own
   * assistant message are not among them, matching what the tool itself sees.
   */
  messages: ModelMessage[];
  /** Abort signal bound to the active run (parent or Subagent). */
  abortSignal?: AbortSignal;
};

/**
 * What a `pre_tool_call` handler may return. Returning `undefined` (or `null`)
 * abstains, so a handler that only cares about side effects leaves the call as
 * it is. Every handler has a veto: a refusal anywhere in the run is the run's
 * answer, an `ask` stands over an `allow` — the user is not asked to overrule a
 * hook — and only a run in which nobody had an opinion leaves the call alone.
 * See `resolveToolStartDecision`, which does the folding.
 */
export type ToolStartDecision = (
  | { decision: "allow" }
  | { decision: "deny"; reason?: string }
  | {
      decision: "ask";
      reason?: string;
      descriptor?: ApprovalRequestDescriptor;
    }
) & {
  /** Single-plugin approval metadata returned by an extension hook. */
  approvalExtension?: JSONObject;
  /** Namespace-isolated approval metadata normalized by ExtensionManager. */
  approvalExtensions?: ExtensionBag;
  /** Optional hidden model context contributed by a `PreToolUse` hook. */
  additionalContext?: string;
};

/**
 * What a `pre_tool_call` hook handler may return: either a full decision or
 * metadata/context contributions without voting on allow/deny/ask.
 */
export type PreToolCallResult =
  | ToolStartDecision
  | {
      decision?: never;
      approvalExtension?: JSONObject;
      approvalExtensions?: ExtensionBag;
      additionalContext?: string;
    };

/** Optional hidden model context returned by a `post_tool_call` handler. */
export type PostToolCallResult = {
  additionalContext?: string;
};

/**
 * Collects namespace-isolated approval extensions across all `pre_tool_call` answers.
 * @param decisions - Answers returned by `pre_tool_call` handlers.
 * @returns Merged approval extension bag, or `undefined` when none exist.
 */
export function collectApprovalExtensions(
  decisions: readonly PreToolCallResult[]
): ExtensionBag | undefined {
  let merged: ExtensionBag | undefined;
  for (const decision of decisions) {
    if (decision.approvalExtensions) {
      merged = mergeExtensionBags(merged, decision.approvalExtensions);
    }
  }
  return merged;
}

/**
 * Folds what every `pre_tool_call` handler said — and what the agent's own
 * approval function said — into the one answer the call gets.
 *
 * The handlers do not outrank one another — they each hold a veto: a refusal
 * anywhere in the run is the run's answer, and no later `allow` talks it out of
 * one. An `ask` stands the same way, since a user answering over a hook's
 * objection is exactly what a refusal is meant to prevent. Priority only breaks
 * ties: the first refusal to have been returned is the one whose reason is
 * reported, and handlers that abstained contribute nothing.
 */
export function resolveToolStartDecision(
  decisions: readonly PreToolCallResult[]
): ToolStartDecision | undefined {
  const denial = decisions.find((decision) => decision.decision === "deny");
  if (denial) {
    return denial;
  }

  const ask = decisions.find((decision) => decision.decision === "ask");
  if (ask) {
    return ask;
  }

  if (decisions.some((decision) => decision.decision === "allow")) {
    return { decision: "allow" };
  }

  return undefined;
}

export type ToolEndEvent = ToolCallHookEvent & {
  outcome: "result" | "error" | "denied";
  /** The tool's return value when it produced one. */
  output?: unknown;
  /** Why the call failed, when it did. */
  errorText?: string;
  durationMs: number;
};

/**
 * The text a denied tool call reports to the model. Spelled here rather than
 * inline because the same wording has to be produced when the turn is rebuilt
 * from stored parts — see `convert-to-model-message.ts`.
 */
export const TOOL_DENIED_TEXT = "Tool call execution denied.";

/**
 * Registry of every hookable event, mapping an event name to the handler that
 * listens for it. Custom events are added by declaration merging, which keeps
 * `on()` fully typed:
 *
 * ```ts
 * declare module "@workspace/agent/hooks-manager" {
 *   interface HooksMap {
 *     tool_called: HookHandler<{ toolName: string }>;
 *   }
 * }
 * ```
 *
 * 命名规则：
 *
 * - `pre_*` / `post_*` 修饰一次动作，表示它发生之前与之后。
 * - `*_start` / `*_end` 圈出主体自己在的一段时间。
 * - `generated` 是一个单点事实，没有配对的另一端。
 *
 * 名字只回答“什么时候”。处理器能改什么，由它的 `R` 回答。
 */
export interface HooksMap {
  session_start: HookHandler<SessionStartHookEvent, SessionStartHookResult>;
  user_prompt: HookHandler<UserPromptHookEvent, UserPromptHookResult>;
  turn_start: HookHandler<TurnStartEvent, RuntimeSettingsPatch>;
  turn_created: HookHandler<TurnCreatedEvent>;
  turn_end: HookHandler<TurnEndEvent>;
  step_start: HookHandler<StepStartEvent, RuntimeSettingsPatch>;
  step_end: HookHandler<StepEndEvent>;
  session_title_generated: HookHandler<TitleGeneratedEvent>;
  pre_compact: HookHandler<CompactionStartEvent>;
  post_compact: HookHandler<CompactionEndEvent>;
  /**
   * Raised once per client tool call, before it runs. This is the only place a
   * call can be turned down or its input rewritten: the tools are executed by
   * the agent loop, not by the SDK, precisely so that this point exists.
   */
  pre_tool_call: HookHandler<ToolCallHookEvent, PreToolCallResult>;
  post_tool_call: HookHandler<ToolEndEvent, PostToolCallResult>;
}

/**
 * A hook for one event. `R` is what the handler may return; the built-in
 * events ignore it, but hosts that act on hook results can type it. Returning
 * `undefined` (or `null`) means "no opinion": {@link HooksManager.emit} then
 * falls back to what an earlier handler returned.
 */
export type HookHandler<T, R = unknown> = (
  event: T,
  api: HookContext
) => Promise<R | null> | R | null | undefined;

export type HookOptions = {
  /**
   * Ordering among the handlers of one event: higher runs first. Handlers
   * sharing a priority run in registration order. Defaults to 0.
   */
  priority?: number;
  /**
   * Whether built-in Subagents inherit this listener from their parent Agent.
   * Defaults to false so session-only hooks (such as Title) stay on the parent.
   */
  inheritInSubagent?: boolean;
};

export type HookEventName = keyof HooksMap & string;

/** The payload a handler of `K` receives, e.g. `TurnStartEvent`. */
export type HookEventOf<K extends HookEventName> = Parameters<HooksMap[K]>[0];

/**
 * The `R` the handlers of `K` return, which is what {@link HooksManager.emit}
 * resolves with. `undefined` and `null` are spelled out because a run where no
 * handler produced a value resolves with nothing, and because `HookHandler`
 * may always abstain — writing it here keeps the generic honest to the type
 * checker.
 */
export type HookResultOf<K extends HookEventName> =
  | Awaited<ReturnType<HooksMap[K]>>
  | undefined;

/**
 * Every value the handlers of `K` produced during one run, in the order they
 * ran. Nullish returns are dropped, so a handler that only cared about side
 * effects contributes nothing — see {@link HooksManager.emitAsyncHooks}.
 *
 * `Exclude` rather than `NonNullable`: the latter collapses `unknown` — the
 * return type of a handler registered without an `R` — to `{}`.
 */
export type HookResultsOf<K extends HookEventName> = Exclude<
  HookResultOf<K>,
  null | undefined
>[];

/**
 * The fields a start patch may change.
 *
 * A plugin written in JavaScript can send any key, so the merge filters on this
 * list instead of trusting the type. `instructions` is absent on purpose: the
 * system prompt has one writer, and it is not a patch.
 */
const PATCHABLE_RUNTIME_FIELDS: ReadonlySet<string> = new Set(["model"]);

/**
 * 合并 `turn_start` / `step_start` 补丁。
 *
 * 宿主必须用 {@link HooksManager.emitAsyncHooks} 收集补丁。`emit` 只保留最后
 * 一个有意见的返回值，会把前面扩展的贡献丢掉。
 */
export function applyRuntimeSettingsPatches(
  base: RuntimeSettings,
  patches: readonly RuntimeSettingsPatch[]
): RuntimeSettings {
  const patchable = patches.map(
    (patch) =>
      Object.fromEntries(
        Object.entries(patch).filter(([field]) =>
          PATCHABLE_RUNTIME_FIELDS.has(field)
        )
      ) as RuntimeSettingsPatch
  );

  return applyPatches(base, patchable);
}

/**
 * 按注册顺序把一个或多个字段补丁合并到 `base`。
 *
 * 默认规则是“后值覆盖前值”：字符串/数字等直接替换，函数拿到当前值再返回
 * 新值。`rules` 可以按字段收紧策略；每个字段的应用互相独立，某个补丁函数
 * 抛错只告警并保留旧值，不会打断 turn。
 *
 * 新增字段只扩展 `T`，这里不需要修改。
 */
export function applyPatches<T extends object>(
  base: T,
  patches: readonly Patch<T>[],
  rules: PatchRules<T> = {}
): T {
  const next = { ...base };

  for (const patch of patches) {
    for (const key of Object.keys(patch) as (keyof T)[]) {
      const value = patch[key];
      if (value === undefined) {
        continue;
      }
      if (
        rules[key]?.skipBlank &&
        typeof value === "string" &&
        value.trim() === ""
      ) {
        continue;
      }

      try {
        const current = next[key];
        const resolved =
          typeof value === "function"
            ? (value as (current: T[keyof T]) => T[keyof T])(current)
            : value;
        Object.assign(next, { [key]: resolved });
      } catch (error) {
        console.warn(`[hooks] "${String(key)}" patch failed:`, error);
      }
    }
  }

  return next;
}

/**
 * Stored form of a registration: the event type is erased because listeners of
 * every event share one map, and `source` keeps the original handler so that
 * `off` can match it by identity.
 */
type Listener = {
  run: (event: unknown, api: HookContext) => unknown;
  once: boolean;
  priority: number;
  inheritInSubagent: boolean;
  source: unknown;
};

const DEFAULT_PRIORITY = 0;

/**
 * Typed registry of lifecycle hooks.
 *
 * ```ts
 * const hooks = new HooksManager();
 * const off = hooks.on("turn_start", (event, api) => {
 *   console.log(event.sessionId, api);
 * });
 * off(); // unsubscribe
 *
 * await hooks.emit("turn_start", event, api); // by the hook owner
 * ```
 *
 * Handlers run sequentially, from the highest priority down, and each one is
 * awaited before the next starts. A handler that throws is reported and
 * skipped so that a single broken hook can never break the agent.
 *
 * `emit` resolves with the result of the run: the last value a handler
 * returned, since a handler that returns `undefined` or `null` abstains
 * instead of clearing it. `emitAsyncHooks` runs the same handlers but keeps
 * every value instead of collapsing them into one.
 */
export class HooksManager {
  private readonly listeners = new Map<string, Listener[]>();

  /** Registers `handler` for `name` and returns its unsubscribe function. */
  on<K extends HookEventName>(
    name: K,
    handler: HooksMap[K],
    options?: HookOptions
  ): () => void {
    return this.add(name, handler, false, options);
  }

  /** Like {@link on}, but the handler is removed right before it runs once. */
  once<K extends HookEventName>(
    name: K,
    handler: HooksMap[K],
    options?: HookOptions
  ): () => void {
    return this.add(name, handler, true, options);
  }

  /**
   * Removes registrations: everything when called empty, every handler of
   * `name` when called with just the event name, or only `handler`.
   */
  off<K extends HookEventName>(name?: K, handler?: HooksMap[K]): void {
    if (name === undefined) {
      this.listeners.clear();
      return;
    }

    const listeners = this.listeners.get(name);
    if (!listeners) {
      return;
    }

    if (handler === undefined) {
      this.listeners.delete(name);
      return;
    }

    const kept = listeners.filter((listener) => listener.source !== handler);
    if (kept.length === 0) {
      this.listeners.delete(name);
      return;
    }

    this.listeners.set(name, kept);
  }

  /**
   * Delivers `event` to every handler registered for `name` and resolves with
   * the result of the run.
   *
   * A handler that returns `undefined` or `null` abstains, so the value an
   * earlier handler produced stays the answer — `emit` therefore resolves with
   * the last non-nullish return value, or `undefined` when no handler had one.
   * A handler that throws abstains the same way.
   *
   * The resolved type is the event's {@link HookResultOf}, i.e. the `R` its
   * handlers were registered with.
   */
  async emit<K extends HookEventName>(
    name: K,
    event: HookEventOf<K>,
    api: HookContext
  ): Promise<HookResultOf<K>> {
    const results = await this.dispatch(name, event, api);
    // Walk backwards so the last handler to have an opinion wins; a nullish
    // value abstains and is skipped rather than clearing an earlier one.
    for (let i = results.length - 1; i >= 0; i -= 1) {
      const value = results[i];
      if (value !== undefined && value !== null) {
        return value as HookResultOf<K>;
      }
    }
    return undefined;
  }

  /**
   * Delivers `event` to every handler registered for `name`, exactly like
   * {@link emit}, and resolves with all of their return values in the order
   * the handlers ran.
   *
   * Where `emit` keeps only the last opinion, this keeps every one of them, so
   * a caller that needs to collect or merge contributions — rather than pick a
   * decision — does not have to smuggle an accumulator into a closure.
   *
   * Handlers that abstain (`undefined`/`null`) or throw contribute nothing, so
   * the array can be shorter than the number of handlers.
   */
  async emitAsyncHooks<K extends HookEventName>(
    name: K,
    event: HookEventOf<K>,
    api: HookContext
  ): Promise<HookResultsOf<K>> {
    const results = await this.dispatch(name, event, api);
    return results.filter(
      (value) => value !== undefined && value !== null
    ) as HookResultsOf<K>;
  }

  /** Whether at least one listener is registered for `name`. */
  hasListeners(name: HookEventName): boolean {
    const listeners = this.listeners.get(name);
    return listeners !== undefined && listeners.length > 0;
  }

  /**
   * Returns a snapshot HooksManager containing only listeners explicitly marked
   * with `inheritInSubagent: true`, preserving priority and registration order.
   */
  cloneForSubagent(): HooksManager {
    const cloned = new HooksManager();
    for (const [name, listeners] of this.listeners) {
      const inherited = listeners.filter(
        (listener) => listener.inheritInSubagent
      );
      if (inherited.length > 0) {
        cloned.listeners.set(name, [...inherited]);
      }
    }
    return cloned;
  }

  /**
   * Runs the handlers of `name` in priority order and returns what each of
   * them returned, nullish values included. A handler that throws is reported
   * and skipped, leaving no entry behind.
   */
  private async dispatch(
    name: string,
    event: HookEventOf<HookEventName>,
    api: HookContext
  ): Promise<unknown[]> {
    const listeners = this.listeners.get(name);
    if (!listeners || listeners.length === 0) {
      return [];
    }

    const results: unknown[] = [];

    // Every mutation swaps in a fresh array, so this one stays stable even if
    // a handler subscribes or unsubscribes while we dispatch.
    for (const listener of listeners) {
      if (listener.once) {
        this.remove(name, listener);
      }

      try {
        results.push(await listener.run(event, api));
      } catch (error) {
        console.warn(`[hooks] "${name}" handler failed:`, error);
      }
    }

    return results;
  }

  private add<K extends HookEventName>(
    name: K,
    handler: HooksMap[K],
    once: boolean,
    options?: HookOptions
  ): () => void {
    // `HooksMap` erases which payload each name carries, so widen the stored
    // signature; `emit` is the only caller and pairs name with its payload.
    const run = handler as HookHandler<unknown>;

    const listener: Listener = {
      run,
      once,
      priority: options?.priority ?? DEFAULT_PRIORITY,
      inheritInSubagent: options?.inheritInSubagent === true,
      source: handler,
    };

    const next = [...(this.listeners.get(name) ?? [])];
    // Insert after the handlers of equal priority so that same-priority
    // handlers keep their registration order.
    const at = next.findIndex((e) => e.priority < listener.priority);
    if (at === -1) {
      next.push(listener);
    } else {
      next.splice(at, 0, listener);
    }
    // Copy-on-write: an `emit` in flight keeps iterating the array it read,
    // so registering here cannot disturb it.
    this.listeners.set(name, next);

    return () => this.remove(name, listener);
  }

  private remove(name: string, listener: Listener): void {
    const listeners = this.listeners.get(name);
    if (!listeners) {
      return;
    }

    const kept = listeners.filter((e) => e !== listener);
    if (kept.length === 0) {
      this.listeners.delete(name);
      return;
    }

    this.listeners.set(name, kept);
  }
}
