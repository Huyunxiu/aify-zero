import { AgentTurnAssembler, heldApprovalTurn } from "@workspace/agent-client";
import type {
  AgentTurn,
  AssemblerModule,
  CompactionRecord,
} from "@workspace/agent-client";
import type { LanguageModelUsage, ModelMessage } from "ai";
import { addLanguageModelUsage } from "ai/internal";

import { projectHistory } from "./compaction/project";
import type { ProjectedHistory, UsageAnchor } from "./compaction/types";
import type { AgentStepResult } from "./kernel/step-runner";
import type { TurnRecord } from "./storage/turn-record";
import type { AgentToolSet } from "./types";
import { generateTurnId } from "./utils/id-util";

export type AgentSessionOptions = {
  turns: AgentTurn<AgentToolSet>[];
  assembler?: AgentTurnAssembler<AgentToolSet>;
  /**
   * 这个 turn 可用的装配模块。
   *
   * 扩展在会话级收集，turn 开始时注入一次：turn 中途变化只影响下一个
   * turn，重放才有确定的结果。
   */
  assemblers?: readonly AssemblerModule<AgentToolSet>[];
};

export class AgentSession {
  turns: AgentTurn<AgentToolSet>[];
  modelMessages: ModelMessage[];
  assembler?: AgentTurnAssembler<AgentToolSet>;
  usage?: LanguageModelUsage;
  totalUsage?: LanguageModelUsage;
  /** 当前 turn 开始时模型侧的历史视图。 */
  projected: ProjectedHistory;
  /** 模型最近一次真正看到的 prompt，用于压力测量。 */
  lastUsage?: UsageAnchor;

  constructor({ turns }: AgentSessionOptions) {
    this.turns = turns;
    this.modelMessages = [];
    this.projected = { messages: [], turnAnchors: [], stepAnchors: [] };
  }

  static toAgentTurns(turns: TurnRecord[]): AgentTurn<AgentToolSet>[] {
    return turns.map((e) => e.content);
  }

  /**
   * 读入一条 branch，得到模型侧历史，但不开启 turn。
   *
   * 手工压缩没有模型回合，只需要投影和锚点；和 `startTurn` 共用同一段
   * 投影逻辑，避免两条路径对同一条 branch 得出不同的理解。
   */
  async loadTurns({ turns }: AgentSessionOptions): Promise<void> {
    this.turns = turns;
    this.projected = await projectHistory(this.turns);
    this.modelMessages = this.projected.messages;
    this.lastUsage = this.projected.usageAnchor;
  }

  async startTurn({
    turns,
    assemblers = [],
  }: AgentSessionOptions): Promise<string> {
    await this.loadTurns({ turns });
    this.assembler = new AgentTurnAssembler<AgentToolSet>({
      turns: this.turns,
      assemblers,
    });
    // A run continues the turn it holds at the head, and starts a new one
    // otherwise. A turn that ended earlier is history: writing it again would
    // change the past that a session reading it has already seen.
    const held = heldApprovalTurn(this.turns);
    return held ? held.id : generateTurnId();
  }

  /**
   * 记住上一步真正发送的 prompt，让下一次压力检查测量真实上下文，
   * 而不是重新估算整段历史。
   */
  noteStepUsage(usage: LanguageModelUsage, messageIndex: number): void {
    const { inputTokens } = usage;
    if (typeof inputTokens === "number" && inputTokens > 0) {
      this.lastUsage = { messageIndex, inputTokens };
    }
  }

  /**
   * 采用一次压缩产生的历史。
   *
   * checkpoint 成为第一条消息，usage 锚点被丢弃：旧锚点描述的是已经不存在的
   * prompt。
   */
  applyCompaction(input: {
    checkpoint: CompactionRecord;
    messages: ModelMessage[];
  }): void {
    this.modelMessages = input.messages;
    this.lastUsage = undefined;
    this.projected = {
      messages: input.messages,
      turnAnchors: [],
      stepAnchors: [],
      checkpoint: input.checkpoint,
    };
  }

  finishStep(stepResult: AgentStepResult) {
    this.modelMessages = stepResult.messages;
    this.usage = stepResult.usage;
    this.totalUsage =
      this.totalUsage === undefined
        ? this.usage
        : addLanguageModelUsage(this.totalUsage, this.usage);
  }

  finishTurn({ turn }: { turn: AgentTurn<AgentToolSet> | undefined }) {
    if (!turn) {
      return;
    }

    // assembler 在 turn.start 时已经把同一个对象放进 turns；再 push 一次会让
    // 同一个 turn 在数组里出现两次。
    if (this.turns.some((candidate) => candidate.id === turn.id)) {
      return;
    }

    this.turns.push(turn);
  }
}
