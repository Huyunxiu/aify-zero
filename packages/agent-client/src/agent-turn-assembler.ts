import { parsePartialJson } from "ai";
import type { ToolSet } from "ai";

import { mergeToolApprovalResponse } from "./tool-approval";
import {
  isAgentCompactionPart,
  isAgentDynamicToolPart,
  isAgentExtensionPart,
  isAgentReasoningPart,
  isAgentSessionTitlePart,
  isAgentStaticToolPart,
  isAgentTextPart,
  isAgentToolPart,
  mergeExtensionBags,
} from "./types";
import type {
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentCompactionPart,
  AgentCompactionStep,
  AgentCompactionTurn,
  AgentCustomContentPart,
  AgentDynamicToolPart,
  AgentExtensionPart,
  AgentExtensionStep,
  AgentPart,
  AgentReasoningPart,
  AgentRetryPart,
  AgentSessionTitlePart,
  AgentSessionTitleStep,
  AgentStaticToolPart,
  AgentStep,
  AgentStreamEvent,
  AgentTextPart,
  AgentToolPart,
  AgentTurn,
  AgentUserStep,
  AgentUserTurn,
  TextStreamStartStepEvent,
  TextStreamStartTurnEvent,
} from "./types";

/**
 * 一个 part 在事件里的地址。
 *
 * 事件里这三个字段总是同时出现，拼出来的 key 只在装配器内部使用。
 */
export interface PartRef {
  readonly turnId: string;
  readonly stepId: string;
  readonly id: string;
}

/**
 * 事件的所有类型。
 *
 * 用 `any` 实例化：tool 事件的判别式藏在 `TypedToolCall<TOOLS>` 上的条件
 * 类型里，泛型未定的时候取不到字面量，整张表的键会塌成 `never`。`any`
 * 把它展开成具体的并集，handler 因此能按 key 收到确切的事件类型。
 */
type AgentEventType = AgentStreamEvent<any>["type"];

type EventOf<K extends AgentEventType> = Extract<
  AgentStreamEvent<any>,
  { type: K }
>;

/** The event types one handler group declares. */
type CoveredEvents<M> = M extends { events: infer E } ? keyof E : never;

/** 缺的 handler：属性名是事件类型，值永远不存在。 */
type MissingHandlers<M extends string> = Record<M, never>;

type AssemblerHandlerMap<TOOLS extends ToolSet> = {
  [K in AgentEventType]: (
    ctx: AssemblerContext<TOOLS>,
    event: EventOf<K>
  ) => void | Promise<void>;
};

type CoreHandlerGroup<TOOLS extends ToolSet> = {
  readonly events: Readonly<Partial<AssemblerHandlerMap<TOOLS>>>;
};

/**
 * Everything a core handler can use.
 *
 * The methods are flat and named by purpose: tree location, streaming parts,
 * and the tool index.
 */
interface AssemblerContext<TOOLS extends ToolSet> {
  findTurn(id: string): AgentTurn<TOOLS> | undefined;
  findStep(id: string): AgentStep<TOOLS> | undefined;
  /** 按 id 插入一条 turn；已存在时只更新索引。 */
  insertTurn(turn: AgentTurn<TOOLS>): void;
  /** 把 step 挂到 turn 上并索引；turn 不存在时只索引。 */
  insertStep(turnId: string, step: AgentStep<TOOLS>): void;
  /** 追加一个不会流式更新的 part，例如 `custom`；step 不存在时丢弃。 */
  appendPart(stepId: string, part: AgentPart<TOOLS>): void;
  /**
   * Retracts one part by id (and optional type). If a matching part is removed
   * and leaves a transient `extension` or `compaction` step empty, drops that
   * step and drops its turn if the turn also becomes empty.
   */
  retractPart(
    turnId: string,
    stepId: string,
    partId: string,
    expectedType?: "extension" | "compaction"
  ): void;

  /**
   * 追加一个流式 part，并登记它中断时的收尾动作。
   *
   * 追加和登记合成一步：只登记不追加，part 不会渲染；只追加不登记，中断时
   * 它会永远停在 `streaming`。`settle` 只执行这里登记的收尾动作。
   */
  openPart(ref: PartRef, part: AgentPart<TOOLS>, onSettle: () => void): void;
  /** 按地址找开着的 part；类型由调用方的 guard 收窄。 */
  findOpenPart(ref: PartRef): AgentPart<TOOLS> | undefined;
  closePart(ref: PartRef): void;
  /** 按 part id 撤销：找到就执行收尾动作并移除记录。 */
  abandonPart(partId: string): void;

  /**
   * 追加一个 tool part，并登记到工具索引。
   *
   * 索引按 `(turn, step, toolCallId)` 定位，和流式 part 分开：tool part 有
   * 自己的状态机，`settle` 不动它；而且它可能在这次流之外被更新——重载后
   * 答复审批、被挂起的调用返回结果，都要在这里找回来。
   */
  openToolPart(
    turnId: string,
    stepId: string,
    toolCallId: string,
    part: AgentToolPart<TOOLS>
  ): void;
  findToolPart(
    turnId: string,
    stepId: string,
    toolCallId: string
  ): AgentToolPart<TOOLS> | undefined;
}

/** The handler signature stored in the table. Each handler narrows its event type. */
type StoredHandler<TOOLS extends ToolSet> = (
  ctx: AssemblerContext<TOOLS>,
  event: AgentStreamEvent<any>
) => void | Promise<void>;

/**
 * Builds the turn / step / part tree from stream events.
 *
 * The handler table is fixed: the assembler always uses the same core handlers.
 * The assembler owns the turn and step indexes, open parts, and change tracking.
 */
export class AgentTurnAssembler<TOOLS extends ToolSet> {
  turns: AgentTurn<TOOLS>[];
  private readonly turnsMap: Map<string, AgentTurn<TOOLS>>;
  private readonly stepsMap: Map<string, AgentStep<TOOLS>>;
  private readonly toolPartMap: Map<string, AgentToolPart<TOOLS>>;
  /**
   * 本流打开、尚未结束的 part，按 {@link PartRef} 拼出的 key 存。
   *
   * `settle` 遍历它执行收尾动作，因此新增流式 part 不需要改 `settle`。
   */
  private readonly openPartMap: Map<
    string,
    { part: AgentPart<TOOLS>; onSettle: () => void }
  >;
  /**
   * 流改动过的每一条 turn，按第一次被改动的顺序排列。
   *
   * 已经结束的 turn 只是其中一种：事件可能落在早就结束的 turn 上——一条
   * `tool.result` 会改写当初被挂起的那个 turn——所以要把 transcript 写回去的
   * 调用方不能只看结束事件。
   *
   * 每条 turn 按引用持有且只记录一次，后来读取的人看到的是它此刻的样子，
   * 而不是它第一次被改动时的样子。
   */
  changedTurns: AgentTurn<TOOLS>[] = [];
  private readonly changedTurnIds = new Set<string>();

  /**
   * 本流改动过、且最后一次改动还没有落库的 step，按第一次被改动的顺序排列。
   *
   * turn 头部和 step 整行分开记账：step 的 `content` 是一条 turn 里最大的
   * 载荷，按 turn 回写会把没变的 step 也重写一遍。写入方写成功后用
   * {@link markStepPersisted} 清掉，剩下的正好是回合结束时要兜底补写的那几条。
   */
  changedSteps: { turnId: string; stepId: string }[] = [];
  private readonly changedStepIds = new Set<string>();

  private readonly handlers: Map<string, StoredHandler<TOOLS>>;
  /** 未知事件只警告一次：版本偏移时不要让同一句话刷满日志。 */
  private readonly warnedTypes = new Set<string>();

  private readonly ctx: AssemblerContext<TOOLS>;

  /**
   * 取一个已经由事件建立起来的 step。
   *
   * 存储层用它在事件到达后读取 step 的最新快照；unknown id 返回 undefined。
   */
  getStep(stepId: string): AgentStep<TOOLS> | undefined {
    return this.stepsMap.get(stepId);
  }

  /**
   * 记录一个 step 已经落库。
   *
   * 只清掉这一条：之后再有事件改它，`push` 会重新记上。写失败时不要调用它，
   * 回合结束的兜底写入会重试。
   */
  markStepPersisted(stepId: string): void {
    if (!this.changedStepIds.delete(stepId)) {
      return;
    }

    const index = this.changedSteps.findIndex(
      (changed) => changed.stepId === stepId
    );
    if (index !== -1) {
      this.changedSteps.splice(index, 1);
    }
  }

  constructor({ turns }: { turns: AgentTurn<TOOLS>[] }) {
    this.turns = turns;
    this.handlers = coreHandlers<TOOLS>();
    this.toolPartMap = new Map<string, AgentToolPart<TOOLS>>();
    this.openPartMap = new Map();
    this.turnsMap = new Map<string, AgentTurn<TOOLS>>();
    this.stepsMap = new Map<string, AgentStep<TOOLS>>();

    for (const turn of turns) {
      this.turnsMap.set(turn.id, turn);
      for (const step of turn.content) {
        this.stepsMap.set(step.id, step);
        for (const part of step.content) {
          if (isAgentToolPart(part)) {
            this.toolPartMap.set(
              toolPartKey(turn.id, step.id, part.toolCallId),
              part
            );
          }
        }
      }
    }

    this.ctx = {
      findTurn: (id) => this.turnsMap.get(id),
      findStep: (id) => this.stepsMap.get(id),
      insertTurn: (turn) => {
        if (!this.turnsMap.has(turn.id)) {
          this.turns.push(turn);
        }
        this.turnsMap.set(turn.id, turn);
        for (const step of turn.content) {
          this.stepsMap.set(step.id, step);
        }
      },
      insertStep: (turnId, step) => {
        const turn = this.turnsMap.get(turnId);
        if (turn) {
          (turn.content as AgentStep<TOOLS>[]).push(step);
        }
        this.stepsMap.set(step.id, step);
      },
      appendPart: (stepId, part) => {
        this.appendPart(stepId, part);
      },
      retractPart: (turnId, stepId, partId, expectedType) => {
        this.retractPart(turnId, stepId, partId, expectedType);
      },
      openPart: (ref, part, onSettle) => {
        if (!this.stepsMap.has(ref.stepId)) {
          return;
        }
        this.appendPart(ref.stepId, part);
        this.openPartMap.set(partRefKey(ref), { part, onSettle });
      },
      findOpenPart: (ref) => this.openPartMap.get(partRefKey(ref))?.part,
      closePart: (ref) => {
        this.openPartMap.delete(partRefKey(ref));
      },
      abandonPart: (partId) => {
        for (const [key, entry] of this.openPartMap) {
          if (!("id" in entry.part) || entry.part.id !== partId) {
            continue;
          }
          this.openPartMap.delete(key);
          entry.onSettle();
          return;
        }
      },
      openToolPart: (turnId, stepId, toolCallId, part) => {
        this.appendPart(stepId, part);
        this.toolPartMap.set(toolPartKey(turnId, stepId, toolCallId), part);
      },
      findToolPart: (turnId, stepId, toolCallId) =>
        this.toolPartMap.get(toolPartKey(turnId, stepId, toolCallId)),
    };
  }

  async push(event: AgentStreamEvent<TOOLS>): Promise<void> {
    const handler = this.handlers.get(event.type);

    if (!handler) {
      this.warnUnhandled(event.type);
      return;
    }

    await handler(this.ctx, event);

    // 事件属于哪条 turn、哪个 step，就是哪个对象被改了，所以记账放在这里，
    // 而不是每个 handler 各记一次。唯一会多记的情况，是事件指向本装配器从未
    // 打开过的 part；此时写回的状态本来就一致，代价只是一次多余的写入，
    // 换来规则只存在于一处。
    const turnId = this.eventTurnId(event);
    this.markChanged(turnId);
    this.markChangedStep(turnId, this.eventStepId(event));
  }

  /**
   * 把流里没有收尾的东西收掉。
   *
   * `turn.finish` / `step.finish` / `*`.end 会把条目从待定表里删掉，所以表里
   * 留下的正好是从未结束的对象；把它们收掉就够了，对正常结束的流是空操作
   * ——那种情况下结束信息已经随 finish 事件到了。
   *
   * 只收尾仍为 `"streaming"` 的 turn 和 step。已经到 `done` 的保持原状：
   * 同一会话里更早的 turn，或在传输失败前就结束的 step，都属于这一类。
   * 存储层会持久化这些对象，把已完成的 step 改写成 aborted，会让 transcript
   * 声称做完的事从未发生。
   *
   * 结果由调用方给出：装配器无法从自己的状态区分传输失败和被取消，只知道
   * 没有任何东西结束。tool part 有自己的状态机，这里不动它。
   */
  settle(outcome: "aborted" | "error"): void {
    for (const turn of this.turnsMap.values()) {
      // 先取到局部变量再比较：直接比较 turn.status 会把属性窄化成
      // `"streaming"`，后面赋 outcome 就成了类型错误。
      const { status } = turn;
      if (status === "streaming") {
        // 断言回可写类型：上面的比较已经把 turn 收窄成 status: "streaming"。
        (turn as { status: string }).status = outcome;
      }
    }

    for (const step of this.stepsMap.values()) {
      this.settleStepStatus(step, outcome);
    }

    this.closeOpenParts(this.openPartMap.keys());
  }

  /**
   * 把一步就地收尾成失败，不动同一回合的其他步。
   *
   * 失败的一步在记录里不留行——没有结果就没有行。但它已经流出的 part 还在
   * 屏幕上：留着 `streaming` 会得到一个永远转圈的旧行，所以这里只收尾那一步
   * 打开的 part。
   *
   * 和 `settle` 一样，只改仍为 `"streaming"` 的 step。它不负责落库：调用方
   * 决定这一步要不要写行。
   */
  settleStep(turnId: string, stepId: string): void {
    const step = this.stepsMap.get(stepId);
    if (step) {
      this.settleStepStatus(step, "error");
    }

    const prefix = partRefPrefix(turnId, stepId);
    this.closeOpenParts(
      [...this.openPartMap.keys()].filter((key) => key.startsWith(prefix))
    );
  }

  /** 把一步改成终态；已经落定的不动。 */
  private settleStepStatus(
    step: AgentStep<TOOLS>,
    outcome: "aborted" | "error"
  ): void {
    const { status } = step;
    if (status === "streaming") {
      (step as { status: string }).status = outcome;
    }
  }

  /** 执行这些 part 打开时登记的收尾动作。 */
  private closeOpenParts(keys: Iterable<string>): void {
    const settled: { onSettle: () => void }[] = [];
    for (const key of keys) {
      const entry = this.openPartMap.get(key);
      if (!entry) {
        continue;
      }
      this.openPartMap.delete(key);
      settled.push(entry);
    }

    for (const entry of settled) {
      entry.onSettle();
    }
  }

  /**
   * Which turn an event mutates for persistence tracking.
   *
   * `turn.steer` delivers a user turn already persisted in the claim
   * transaction, so it does not enter `changedTurns`.
   */
  private eventTurnId(event: AgentStreamEvent<TOOLS>): string | undefined {
    if (
      event.type === "abort" ||
      event.type === "error" ||
      event.type === "compaction.error" ||
      event.type === "turn.steer"
    ) {
      return undefined;
    }

    return event.turnId;
  }

  /**
   * Which step an event mutates for persistence tracking.
   *
   * `turn.*` events only affect turn headers or already-persisted steering
   * turns, so they do not enter `changedSteps`.
   */
  private eventStepId(event: AgentStreamEvent<TOOLS>): string | undefined {
    if (
      event.type === "turn.start" ||
      event.type === "turn.finish" ||
      event.type === "turn.steer" ||
      event.type === "abort" ||
      event.type === "error" ||
      event.type === "compaction.error"
    ) {
      return undefined;
    }

    return event.stepId;
  }

  /** Retracts a part by id (and optional type) and drops empty transient steps. */
  private retractPart(
    turnId: string,
    stepId: string,
    partId: string,
    expectedType?: "extension" | "compaction"
  ): void {
    const step = this.stepsMap.get(stepId);
    if (!step) {
      return;
    }
    const content = step.content as AgentPart<TOOLS>[];
    const index = content.findIndex(
      (part) =>
        "id" in part &&
        part.id === partId &&
        (expectedType === undefined || part.type === expectedType)
    );
    if (index === -1) {
      return;
    }
    content.splice(index, 1);
    this.dropStepIfEmpty(turnId, stepId);
  }

  /** 把 part 追加到 step；step 不存在时丢弃。 */
  private appendPart(stepId: string, part: AgentPart<TOOLS>): void {
    const step = this.stepsMap.get(stepId);
    if (step) {
      (step.content as AgentPart<TOOLS>[]).push(part);
    }
  }

  /**
   * Drops an empty transient marker step (`extension` or `compaction`) from
   * the turn and index; primary conversation steps (`assistant`, `user`, etc.)
   * are kept intact so subsequent events in that step never drop.
   */
  private dropStepIfEmpty(turnId: string, stepId: string): void {
    const step = this.stepsMap.get(stepId);
    if (
      !step ||
      step.content.length > 0 ||
      (step.type !== "extension" && step.type !== "compaction")
    ) {
      return;
    }

    this.stepsMap.delete(stepId);
    const turn = this.turnsMap.get(turnId);
    if (!turn) {
      return;
    }

    const steps = turn.content as AgentStep<TOOLS>[];
    const index = steps.findIndex((candidate) => candidate.id === stepId);
    if (index !== -1) {
      steps.splice(index, 1);
    }
  }

  /**
   * 记录一条 turn 被改动，只在第一次时记录。
   *
   * turn 是查出来的，不是从事件里拼出来的：流可能指向本装配器从未装载过的
   * turn，而不持有的 turn 也交不回去。
   */
  private markChanged(turnId: string | undefined): void {
    if (!turnId || this.changedTurnIds.has(turnId)) {
      return;
    }

    const turn = this.turnsMap.get(turnId);
    if (!turn) {
      return;
    }

    this.changedTurnIds.add(turnId);
    this.changedTurns.push(turn);
  }

  /**
   * 记录一个 step 被改动，只在第一次时记录。
   *
   * 和 `markChanged` 一样，只记本装配器真正持有的 step：事件指向没打开过的
   * step 时，写回它也不会命中任何行。
   */
  private markChangedStep(
    turnId: string | undefined,
    stepId: string | undefined
  ): void {
    if (
      !turnId ||
      !stepId ||
      this.changedStepIds.has(stepId) ||
      !this.stepsMap.has(stepId)
    ) {
      return;
    }

    this.changedStepIds.add(stepId);
    this.changedSteps.push({ turnId, stepId });
  }

  private warnUnhandled(type: string): void {
    if (this.warnedTypes.has(type)) {
      return;
    }

    this.warnedTypes.add(type);
    console.warn(`AgentTurnAssembler#push no handler for event ${type}`);
  }
}

/** 带 `\u0000` 的 key 拼不出歧义，因为 id 里不会有这个字符。 */
const PART_REF_SEPARATOR = "\u0000";

function partRefKey(ref: PartRef): string {
  return [ref.turnId, ref.stepId, ref.id].join(PART_REF_SEPARATOR);
}

/** 同一个 step 的全部 part：前缀匹配就够，id 不会带分隔符。 */
function partRefPrefix(turnId: string, stepId: string): string {
  return [turnId, stepId, ""].join(PART_REF_SEPARATOR);
}

function toolPartKey(
  turnId: string,
  stepId: string,
  toolCallId: string
): string {
  return [turnId, stepId, toolCallId].join("\u0000");
}

/** Build the fixed handler table from the core handler groups. */
function coreHandlers<TOOLS extends ToolSet>(): Map<
  string,
  StoredHandler<TOOLS>
> {
  const groups = [
    turnHandlers<TOOLS>(),
    stepHandlers<TOOLS>(),
    textHandlers<TOOLS>(),
    reasoningHandlers<TOOLS>(),
    customHandlers<TOOLS>(),
    sessionTitleHandlers<TOOLS>(),
    extensionPartHandlers<TOOLS>(),
    toolHandlers<TOOLS>(),
    compactionHandlers<TOOLS>(),
    lifecycleHandlers<TOOLS>(),
  ];

  type Missing = Exclude<
    AgentEventType,
    CoveredEvents<(typeof groups)[number]>
  >;

  const checked = groups satisfies CoreHandlerGroup<TOOLS>[] &
    MissingHandlers<Missing>;

  const handlers = new Map<string, StoredHandler<TOOLS>>();
  for (const group of checked) {
    for (const [type, handler] of Object.entries(group.events)) {
      handlers.set(type, handler as StoredHandler<TOOLS>);
    }
  }
  return handlers;
}

/** turn 的生命周期，以及回合运行中插入的引导消息。 */
function turnHandlers<TOOLS extends ToolSet>() {
  return {
    events: {
      "turn.start": (ctx, event) => {
        const existing = ctx.findTurn(event.turnId);
        if (existing) {
          existing.status = "streaming";
          return;
        }

        const turn = createTurn<TOOLS>(event);
        if (turn) {
          ctx.insertTurn(turn);
        }
      },

      "turn.finish": (ctx, event) => {
        const turn = ctx.findTurn(event.turnId);
        if (!turn) {
          return;
        }

        turn.status = event.status;
        // 第二个条件是把 turn 收窄成 error 分支；没有它取不到 `error` 字段。
        if (event.status === "error" && turn.status === "error") {
          turn.error = event.error;
        }
        if (event.status === "aborted" && turn.status === "aborted") {
          turn.abortReason = event.abortReason;
        }
        if (event.status === "interrupted" && turn.status === "interrupted") {
          turn.interruptReason = event.interruptReason;
          turn.interruptDetail = event.interruptDetail;
        }
        if (event.usage !== undefined) {
          turn.usage = event.usage;
        }
        if (event.performance !== undefined) {
          turn.performance = event.performance;
        }
        if (event.contextTokens !== undefined) {
          turn.contextTokens = event.contextTokens;
        }
        turn.completedAt = event.createdAt;
      },

      "turn.steer": (ctx, event) => {
        const existing = ctx.findTurn(event.turn.id);
        if (existing) {
          Object.assign(existing, event.turn);
          ctx.insertTurn(existing);
          return;
        }

        ctx.insertTurn(event.turn);
      },
    },
  } satisfies CoreHandlerGroup<TOOLS>;
}

/** step 的生命周期。 */
function stepHandlers<TOOLS extends ToolSet>() {
  return {
    events: {
      "step.start": (ctx, event) => {
        const existing = ctx.findStep(event.stepId);
        if (existing) {
          existing.status = "streaming";
          return;
        }

        const step = createStep<TOOLS>(event);
        if (step) {
          ctx.insertStep(event.turnId, step);
        }
      },

      // 重试记录挂在发起它的那一步上。事件总是在 `step.start` 之后到达，所以
      // 这一步已经存在；不在就说明流错位了，没有地方可以画。
      "step.retry": (ctx, event) => {
        const step = ctx.findStep(event.stepId);
        if (!step || step.type !== "assistant") {
          return;
        }

        const part: AgentRetryPart = {
          type: "retry",
          index: event.index,
          maxRetries: event.maxRetries,
          reason: event.reason,
          createdAt: event.createdAt,
        };
        ctx.appendPart(event.stepId, part);
      },

      "step.finish": (ctx, event) => {
        const step = ctx.findStep(event.stepId);
        if (!step) {
          return;
        }

        step.status = event.status;
        // 同 turn.finish：第二个条件用来收窄类型。
        if (event.status === "error" && step.status === "error") {
          step.error = event.error;
        }
        if (event.status === "aborted" && step.status === "aborted") {
          step.abortReason = event.abortReason;
        }
        if (event.usage !== undefined) {
          step.usage = event.usage;
        }
        if (event.metadata !== undefined) {
          step.metadata = event.metadata;
        }
        if (event.finishReason !== undefined) {
          step.finishReason = event.finishReason;
        }
        if (event.rawFinishReason !== undefined) {
          step.rawFinishReason = event.rawFinishReason;
        }
        if (event.providerMetadata !== undefined) {
          step.providerMetadata = event.providerMetadata;
        }
        step.completedAt = event.createdAt;
      },

      // 因审批而挂起的 step 在工具调用执行前就已经结束，耗时是后来才到的，
      // 所以只替换 performance：step 的状态、usage 和结束时间已经是对的。
      "step.metadata": (ctx, event) => {
        const step = ctx.findStep(event.stepId);
        if (step) {
          step.metadata = { ...step.metadata, ...event.metadata };
        }
      },
    },
  } satisfies CoreHandlerGroup<TOOLS>;
}

/** 模型写出的文本。 */
function textHandlers<TOOLS extends ToolSet>() {
  return {
    events: {
      "text.start": (ctx, event) => {
        const part: AgentTextPart = {
          type: "text",
          text: "",
          providerMetadata: event.providerMetadata,
          state: "streaming",
          createdAt: event.createdAt,
        };

        ctx.openPart(event, part, () => {
          // 这些 part 在这里收尾，而不是等自己的 `text.end`，所以没有事件
          // 时间可用：读时钟代替。
          part.state = "done";
          part.completedAt = Date.now();
        });
      },

      "text.delta": (ctx, event) => {
        const part = ctx.findOpenPart(event);
        if (!part || !isAgentTextPart(part)) {
          return;
        }

        part.text += event.text;
        part.completedAt = event.createdAt;
        part.providerMetadata = event.providerMetadata ?? part.providerMetadata;
      },

      "text.end": (ctx, event) => {
        const part = ctx.findOpenPart(event);
        if (!part || !isAgentTextPart(part)) {
          return;
        }

        part.state = "done";
        part.completedAt = event.createdAt;
        part.providerMetadata = event.providerMetadata ?? part.providerMetadata;
        ctx.closePart(event);
      },
    },
  } satisfies CoreHandlerGroup<TOOLS>;
}

/** 模型的推理文本。 */
function reasoningHandlers<TOOLS extends ToolSet>() {
  return {
    events: {
      "reasoning.start": (ctx, event) => {
        const part: AgentReasoningPart = {
          type: "reasoning",
          text: "",
          providerMetadata: event.providerMetadata,
          state: "streaming",
          createdAt: event.createdAt,
        };

        ctx.openPart(event, part, () => {
          part.state = "done";
          part.completedAt = Date.now();
        });
      },

      "reasoning.delta": (ctx, event) => {
        const part = ctx.findOpenPart(event);
        if (!part || !isAgentReasoningPart(part)) {
          return;
        }

        part.text += event.text;
        part.completedAt = event.createdAt;
        part.providerMetadata = event.providerMetadata ?? part.providerMetadata;
      },

      "reasoning.end": (ctx, event) => {
        const part = ctx.findOpenPart(event);
        if (!part || !isAgentReasoningPart(part)) {
          return;
        }

        part.state = "done";
        part.completedAt = event.createdAt;
        part.providerMetadata = event.providerMetadata ?? part.providerMetadata;
        ctx.closePart(event);
      },
    },
  } satisfies CoreHandlerGroup<TOOLS>;
}

/** provider 自带的、装配器不解释的内容。 */
function customHandlers<TOOLS extends ToolSet>() {
  return {
    events: {
      custom: (ctx, event) => {
        const part: AgentCustomContentPart = {
          type: "custom",
          kind: event.kind,
          providerMetadata: event.providerMetadata,
        };
        ctx.appendPart(event.stepId, part);
      },
    },
  } satisfies CoreHandlerGroup<TOOLS>;
}

/** 会话标题。 */
function sessionTitleHandlers<TOOLS extends ToolSet>() {
  return {
    events: {
      "session.title.start": (ctx, event) => {
        const part: AgentSessionTitlePart = {
          id: event.id,
          type: "session.title",
          state: "streaming",
        };

        ctx.openPart(event, part, () => {
          // 标题没有完成时间；中断时只把状态收掉，否则它会永远停在 streaming。
          part.state = "done";
        });
      },

      "session.title.end": (ctx, event) => {
        const part = ctx.findOpenPart(event);
        if (!part || !isAgentSessionTitlePart(part)) {
          return;
        }

        part.title = event.title;
        part.state = "done";
        ctx.closePart(event);
      },
    },
  } satisfies CoreHandlerGroup<TOOLS>;
}

/** 工具调用的状态机。 */
function toolHandlers<TOOLS extends ToolSet>() {
  return {
    events: {
      "tool.input-start": (ctx, event) => {
        if (event.dynamic) {
          const part: AgentDynamicToolPart = {
            type: "dynamic-tool",
            state: "input-streaming",
            toolCallId: event.id,
            toolName: event.toolName,
            ...(event.pluginId === undefined
              ? {}
              : { pluginId: event.pluginId }),
            input: undefined,
            rawInput: "",
            providerExecuted: event.providerExecuted,
            callProviderMetadata: event.providerMetadata,
            title: event.title,
            toolMetadata: event.toolMetadata,
            ...(event.extensions === undefined
              ? {}
              : { extensions: event.extensions }),
          };
          ctx.openToolPart(event.turnId, event.stepId, event.id, part);
          return;
        }

        const part: AgentStaticToolPart<TOOLS> = {
          type: `tool-${event.toolName}`,
          state: "input-streaming",
          toolCallId: event.id,
          input: undefined,
          rawInput: "",
          providerExecuted: event.providerExecuted,
          callProviderMetadata: event.providerMetadata,
          title: event.title,
          toolMetadata: event.toolMetadata,
          ...(event.extensions === undefined
            ? {}
            : { extensions: event.extensions }),
        };
        ctx.openToolPart(event.turnId, event.stepId, event.id, part);
      },

      "tool.input-delta": async (ctx, event) => {
        const part = ctx.findToolPart(event.turnId, event.stepId, event.id);
        if (!part) {
          return;
        }

        part.rawInput += event.delta;
        const { value: partialArgs } = await parsePartialJson(part.rawInput);
        part.input = partialArgs;
        part.callProviderMetadata = event.providerMetadata;
      },

      "tool.input-end": (ctx, event) => {
        const part = ctx.findToolPart(event.turnId, event.stepId, event.id);
        if (!part) {
          return;
        }

        part.state = "input-available";
        part.callProviderMetadata = event.providerMetadata;
      },

      "tool.approval-request": (ctx, event) => {
        const part = ctx.findToolPart(event.turnId, event.stepId, event.id);
        if (!part) {
          return;
        }

        part.state = "approval-requested";
        part.approval = {
          id: event.approvalId,
          ...(event.approvalDescriptor
            ? { descriptor: event.approvalDescriptor }
            : {}),
          ...(Object.hasOwn(event, "inputSchemaInput")
            ? { inputSchemaInput: event.inputSchemaInput }
            : {}),
          ...(event.reason ? { requestReason: event.reason } : {}),
          ...(event.isAutomatic === true ? { isAutomatic: true } : {}),
          ...(event.signature ? { signature: event.signature } : {}),
          ...(event.extensions ? { extensions: event.extensions } : {}),
          createdAt: event.createdAt,
        };
        if (event.modelContext !== undefined) {
          part.modelContext = event.modelContext;
        }
      },

      "tool.approval-response": (ctx, event) => {
        const part = ctx.findToolPart(event.turnId, event.stepId, event.id);
        if (!part) {
          console.warn(
            `AgentTurnAssembler#push no tool invocation for approval response ${event.approvalId}`
          );
          return;
        }

        part.state = "approval-responded";
        part.approval = mergeToolApprovalResponse(part.approval, event);
        if (event.providerExecuted) {
          part.providerExecuted = event.providerExecuted;
        }
        if (event.providerMetadata) {
          part.callProviderMetadata = event.providerMetadata;
        }
      },

      "tool.call": (ctx, event) => {
        const part = ctx.findToolPart(
          event.turnId,
          event.stepId,
          event.toolCallId
        );
        if (!part) {
          return;
        }

        if (isAgentDynamicToolPart(part)) {
          if (event.invalid) {
            part.state = "output-error";
            part.errorText =
              (event.error as string | undefined) ?? "Invalid tool call";
          } else {
            part.state = "input-available";
          }
          part.input = event.input;
          part.title = event.title;
          part.toolCallId = event.toolCallId;
          part.toolMetadata = event.toolMetadata;
          part.toolName = event.toolName;
          part.providerExecuted = event.providerExecuted;
          part.callProviderMetadata = event.providerMetadata;
        } else if (isAgentStaticToolPart(part)) {
          if (event.invalid) {
            part.state = "output-error";
            part.errorText =
              (event.error as string | undefined) ?? "Invalid tool call";
          } else {
            part.state = "input-available";
          }
          part.input = event.input;
          part.title = event.title;
          part.toolCallId = event.toolCallId;
          part.toolMetadata = event.toolMetadata;
          part.providerExecuted = event.providerExecuted;
          part.callProviderMetadata = event.providerMetadata;
        }
      },

      "tool.result": (ctx, event) => {
        const part = ctx.findToolPart(
          event.turnId,
          event.stepId,
          event.toolCallId
        );
        if (!part) {
          return;
        }

        if (isAgentDynamicToolPart(part)) {
          part.state = "output-available";
          part.errorText = undefined;
          part.input = event.input;
          part.title = event.title;
          part.toolCallId = event.toolCallId;
          part.toolMetadata = event.toolMetadata;
          part.toolName = event.toolName;
          part.providerExecuted = event.providerExecuted;
          part.output = event.output;
          part.resultProviderMetadata = event.providerMetadata;
          part.preliminary = event.preliminary;
          if (event.modelContext !== undefined) {
            part.modelContext = event.modelContext;
          }
        } else if (isAgentStaticToolPart(part)) {
          part.state = "output-available";
          part.errorText = undefined;
          part.input = event.input;
          part.title = event.title;
          part.toolCallId = event.toolCallId;
          part.toolMetadata = event.toolMetadata;
          part.providerExecuted = event.providerExecuted;
          part.output = event.output;
          part.resultProviderMetadata = event.providerMetadata;
          part.preliminary = event.preliminary;
          if (event.modelContext !== undefined) {
            part.modelContext = event.modelContext;
          }
        }
      },

      "tool.output-denied": (ctx, event) => {
        const part = ctx.findToolPart(
          event.turnId,
          event.stepId,
          event.toolCallId
        );
        if (!part) {
          return;
        }

        if (isAgentDynamicToolPart(part)) {
          part.state = "output-denied";
          part.errorText = event.errorText;
          part.toolCallId = event.toolCallId;
          part.toolName = event.toolName;
          part.providerExecuted = event.providerExecuted;
          if (event.extensions !== undefined) {
            part.extensions = mergeExtensionBags(
              part.extensions,
              event.extensions
            );
          }
          if (event.modelContext !== undefined) {
            part.modelContext = event.modelContext;
          }
        } else if (isAgentStaticToolPart(part)) {
          part.state = "output-denied";
          part.errorText = event.errorText;
          part.toolCallId = event.toolCallId;
          part.providerExecuted = event.providerExecuted;
          if (event.extensions !== undefined) {
            part.extensions = mergeExtensionBags(
              part.extensions,
              event.extensions
            );
          }
          if (event.modelContext !== undefined) {
            part.modelContext = event.modelContext;
          }
        }
      },

      "tool.error": (ctx, event) => {
        const part = ctx.findToolPart(
          event.turnId,
          event.stepId,
          event.toolCallId
        );
        if (!part) {
          return;
        }

        if (isAgentDynamicToolPart(part)) {
          part.state = "output-error";
          part.errorText = event.error ? (event.error as string) : undefined;
          part.input = event.input;
          part.title = event.title;
          part.toolCallId = event.toolCallId;
          part.toolMetadata = event.toolMetadata;
          part.toolName = event.toolName;
          part.providerExecuted = event.providerExecuted;
          part.resultProviderMetadata = event.providerMetadata;
          if (event.modelContext !== undefined) {
            part.modelContext = event.modelContext;
          }
        } else if (isAgentStaticToolPart(part)) {
          part.state = "output-error";
          part.errorText = event.error ? (event.error as string) : undefined;
          part.input = event.input;
          part.title = event.title;
          part.toolCallId = event.toolCallId;
          part.toolMetadata = event.toolMetadata;
          part.providerExecuted = event.providerExecuted;
          part.resultProviderMetadata = event.providerMetadata;
          if (event.modelContext !== undefined) {
            part.modelContext = event.modelContext;
          }
        }
      },
    },
  } satisfies CoreHandlerGroup<TOOLS>;
}

/** 压缩标记：开始即可见，失败不留痕迹。 */
function compactionHandlers<TOOLS extends ToolSet>() {
  return {
    events: {
      "compaction.start": (ctx, event) => {
        const step = ctx.findStep(event.stepId);
        if (!step || step.type !== "compaction") {
          console.warn(
            `AgentTurnAssembler#push compaction.start without a compaction step ${event.id}`
          );
          return;
        }

        const part: AgentCompactionPart = {
          type: "compaction",
          id: event.id,
          state: "streaming",
          createdAt: event.createdAt,
        };
        ctx.openPart(event, part, () => {
          // 摘要没有到达，没有标记可留。移除这个 part 就把 turn 恢复到尝试
          // 之前的样子；step 只剩它时一起删掉。
          ctx.retractPart(event.turnId, event.stepId, part.id, "compaction");
        });
      },

      "compaction.end": (ctx, event) => {
        const pending = ctx.findOpenPart(event);
        if (pending) {
          // 同 id 的 part 不是压缩标记：不覆盖它，也不另建一个。
          if (!isAgentCompactionPart(pending)) {
            return;
          }
          pending.state = "done";
          pending.completedAt = event.createdAt;
          pending.record = event.record;
          ctx.closePart(event);
          return;
        }

        // 没有 start 的 end 也要提交：记录才是目的，它指名的 step 足够承载。
        const step = ctx.findStep(event.stepId);
        if (!step || step.type !== "compaction") {
          console.warn(
            `AgentTurnAssembler#push compaction.end without a compaction step ${event.id}`
          );
          return;
        }
        step.content.push({
          type: "compaction",
          id: event.id,
          state: "done",
          createdAt: event.createdAt,
          record: event.record,
        });
      },

      "compaction.error": (ctx, event) => {
        // `compaction.error` 指名的是压缩，不是 step，所以按它自己的 id 找。
        ctx.abandonPart(event.id);
      },
    },
  } satisfies CoreHandlerGroup<TOOLS>;
}

/** Declarative extension content part lifecycle. */
function extensionPartHandlers<TOOLS extends ToolSet>() {
  const findPartInStep = (
    ctx: AssemblerContext<TOOLS>,
    stepId: string,
    partId: string
  ): AgentExtensionPart | undefined => {
    const step = ctx.findStep(stepId);
    if (!step) {
      return undefined;
    }
    for (const candidate of step.content as AgentPart<TOOLS>[]) {
      if (isAgentExtensionPart(candidate) && candidate.id === partId) {
        return candidate;
      }
    }
    return undefined;
  };

  return {
    events: {
      "extension.part.upsert": (ctx, event) => {
        const open = ctx.findOpenPart(event);
        const existing =
          open && isAgentExtensionPart(open)
            ? open
            : findPartInStep(ctx, event.stepId, event.id);

        if (existing) {
          if (existing.pluginId !== event.pluginId) {
            return;
          }
          existing.data = event.data;
          existing.version = event.version;
          existing.visibility = event.visibility;
          if (event.fallback !== undefined) {
            existing.fallback = event.fallback;
          }
          if (event.state === "done") {
            existing.state = "done";
            existing.completedAt = event.createdAt;
            ctx.closePart(event);
          }
          return;
        }

        const state = event.state ?? "streaming";
        const part: AgentExtensionPart = {
          type: "extension",
          id: event.id,
          pluginId: event.pluginId,
          kind: event.kind,
          version: event.version,
          state,
          visibility: event.visibility,
          data: event.data,
          ...(event.fallback !== undefined ? { fallback: event.fallback } : {}),
          createdAt: event.createdAt,
          ...(state === "done" ? { completedAt: event.createdAt } : {}),
        };

        if (state === "done") {
          ctx.appendPart(event.stepId, part);
          return;
        }

        ctx.openPart(event, part, () => {
          if (event.onInterrupt === "retract") {
            ctx.retractPart(event.turnId, event.stepId, part.id, "extension");
            return;
          }
          part.state = "done";
          part.completedAt = Date.now();
        });
      },

      "extension.part.end": (ctx, event) => {
        const open = ctx.findOpenPart(event);
        const target =
          open && isAgentExtensionPart(open)
            ? open
            : findPartInStep(ctx, event.stepId, event.id);
        if (!target) {
          return;
        }
        if (
          event.pluginId !== undefined &&
          target.pluginId !== event.pluginId
        ) {
          return;
        }

        if (event.data !== undefined) {
          target.data = event.data;
        }
        if (event.fallback !== undefined) {
          target.fallback = event.fallback;
        }
        target.state = "done";
        target.completedAt = event.createdAt;
        ctx.closePart(event);
      },

      "extension.part.retract": (ctx, event) => {
        const open = ctx.findOpenPart(event);
        const target =
          open && isAgentExtensionPart(open)
            ? open
            : findPartInStep(ctx, event.stepId, event.id);
        if (!target) {
          return;
        }
        if (
          event.pluginId !== undefined &&
          target.pluginId !== event.pluginId
        ) {
          return;
        }
        if (open && isAgentExtensionPart(open)) {
          ctx.closePart(event);
        }
        ctx.retractPart(event.turnId, event.stepId, event.id, "extension");
      },
    },
  } satisfies CoreHandlerGroup<TOOLS>;
}

/** 不改变 transcript 的事件。 */
function lifecycleHandlers<TOOLS extends ToolSet>() {
  return {
    events: {
      error: (_ctx, event) => {
        console.error("AgentTurnAssembler#push error", event.error);
      },
      abort: () => {
        // 不改变任何东西
      },
    },
  } satisfies CoreHandlerGroup<TOOLS>;
}

function createTurn<TOOLS extends ToolSet>(
  event: TextStreamStartTurnEvent
): AgentTurn<TOOLS> | undefined {
  switch (event.turnType) {
    case "user": {
      const turn: AgentUserTurn = {
        type: "user",
        id: event.turnId,
        createdAt: event.createdAt,
        status: "streaming",
        content: [],
      };
      return turn;
    }
    case "assistant": {
      const turn: AgentAssistantTurn<TOOLS> = {
        type: "assistant",
        id: event.turnId,
        createdAt: event.createdAt,
        status: "streaming",
        content: [],
      };
      return turn;
    }
    case "compaction": {
      const turn: AgentCompactionTurn = {
        type: "compaction",
        id: event.turnId,
        createdAt: event.createdAt,
        status: "streaming",
        content: [],
      };
      return turn;
    }
    default: {
      console.error(
        `AgentTurnAssembler#startTurn unknown event ${JSON.stringify(event)}`
      );
      return undefined;
    }
  }
}

function createStep<TOOLS extends ToolSet>(
  event: TextStreamStartStepEvent
): AgentStep<TOOLS> | undefined {
  switch (event.stepType) {
    case "user": {
      const step: AgentUserStep = {
        type: "user",
        id: event.stepId,
        createdAt: event.createdAt,
        status: "streaming",
        content: [],
      };
      return step;
    }
    case "assistant": {
      const step: AgentAssistantStep<TOOLS> = {
        type: "assistant",
        id: event.stepId,
        createdAt: event.createdAt,
        status: "streaming",
        content: [],
        request: event.request,
      };
      return step;
    }
    case "compaction": {
      const step: AgentCompactionStep = {
        type: "compaction",
        id: event.stepId,
        createdAt: event.createdAt,
        status: "streaming",
        content: [],
        request: event.request,
      };
      return step;
    }
    case "session.title": {
      const step: AgentSessionTitleStep = {
        type: "session.title",
        id: event.stepId,
        createdAt: event.createdAt,
        status: "streaming",
        content: [],
        request: event.request,
      };
      return step;
    }
    case "extension": {
      const step: AgentExtensionStep = {
        type: "extension",
        id: event.stepId,
        pluginId: event.pluginId,
        kind: event.kind,
        createdAt: event.createdAt,
        status: "streaming",
        content: [],
        ...(event.request !== undefined ? { request: event.request } : {}),
      };
      return step;
    }
    case "steering": {
      // 引导 step 由 `turn.steer` 整体送达，不会从 step.start 开始。
      console.log(
        `AgentTurnAssembler#startStep unexpected steering event ${JSON.stringify(event)}`
      );
      return undefined;
    }
    default: {
      console.log(
        `AgentTurnAssembler#startStep unknown event ${JSON.stringify(event)}`
      );
      return undefined;
    }
  }
}
