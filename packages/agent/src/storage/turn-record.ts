import { emptyTurnSummary } from "@workspace/agent-client";
import type {
  AgentStep,
  AgentTurn,
  RecordedStep,
} from "@workspace/agent-client";
import type {
  FinishReason,
  LanguageModelUsage,
  ProviderMetadata,
  StepResultPerformance,
} from "ai";

import type { AgentToolSet } from "../types";
import type {
  StepWrite,
  TurnRecord,
  TurnRow,
  TurnTableRow,
  TurnWrite,
} from "./types";

export type { TurnRecord, TurnWrite } from "./types";

/**
 * turn 行上除 step 之外的字段。
 *
 * 这些字段属于 turn 本身，不属于任何 step；它们以 JSON 存在 `turn.detail`
 * 里，读取时再展开回 `AgentTurn`。
 */
export type TurnDetail = {
  usage?: LanguageModelUsage;
  performance?: StepResultPerformance;
  finishReason?: FinishReason;
  rawFinishReason?: string;
  providerMetadata?: ProviderMetadata;
  error?: unknown;
  abortReason?: string;
};

/** 从完整 turn 中取出要落进 `turn.detail` 的字段；只保留有值的。 */
export function turnDetailOf(turn: AgentTurn): TurnDetail {
  const detail: TurnDetail = {};

  if (turn.usage !== undefined) {
    detail.usage = turn.usage;
  }
  if (turn.performance !== undefined) {
    detail.performance = turn.performance;
  }
  if (turn.finishReason !== undefined) {
    detail.finishReason = turn.finishReason;
  }
  if (turn.rawFinishReason !== undefined) {
    detail.rawFinishReason = turn.rawFinishReason;
  }
  if (turn.providerMetadata !== undefined) {
    detail.providerMetadata = turn.providerMetadata;
  }
  if (turn.status === "error") {
    detail.error = turn.error;
  }
  if (turn.status === "aborted") {
    detail.abortReason = turn.abortReason;
  }

  return detail;
}

/** 把一条完整 turn 转成 turn 行；status/detail/completedAt 从 content 推导。 */
export function toTurnRow(turn: TurnWrite): TurnRow {
  return {
    turnId: turn.id,
    sessionId: turn.sessionId,
    type: turn.type,
    metadata: turn.metadata ?? {},
    parentId: turn.parentId ?? null,
    status: turn.content.status,
    detail: turnDetailOf(turn.content),
    runId: turn.runId ?? null,
    // The store updates the summary incrementally as steps settle.
    summary: emptyTurnSummary(),
    completedAt:
      turn.content.completedAt === undefined
        ? null
        : new Date(turn.content.completedAt),
    createdAt: turn.createdAt,
    updatedAt: new Date(),
  };
}

/**
 * 把一条完整 turn 的 step 转成 step 行。
 *
 * `seq` 就是数组下标：turn 内的 step 只追加、不重排，所以下标是稳定的。
 * `streamId` 记录产生这些 step 的运行；老数据或非流式写入传 `undefined`。
 */
export function toStepRows({
  turnId,
  sessionId,
  content,
  streamId,
}: {
  turnId: string;
  sessionId: string;
  content: AgentTurn;
  streamId?: string;
}): StepWrite[] {
  return content.content.map(
    (step, seq): StepWrite => ({
      stepId: step.id,
      turnId,
      sessionId,
      seq,
      streamId: streamId ?? null,
      type: step.type,
      status: step.status,
      content: step as AgentStep<AgentToolSet>,
      createdAt: new Date(step.createdAt),
      updatedAt: new Date(),
    })
  );
}

export type { RecordedStep };

/**
 * Filter out steps of the active streaming run so a reader does not render them twice.
 *
 * Steps of earlier runs stay so reloads keep previously settled output.
 */
export function visibleStepsForTurn<T extends RecordedStep>(
  status: TurnTableRow["status"],
  steps: readonly T[],
  activeStreamId?: string
): readonly T[] {
  return status === "streaming" && activeStreamId !== undefined
    ? steps.filter((step) => step.runId !== activeStreamId)
    : steps;
}

/**
 * Build one turn's content from its row and its recorded steps.
 *
 * A streaming turn hides the steps of the active run: the client rebuilds those
 * from the stream's replay, and returning them too would draw the same text
 * twice. Steps of an earlier run stay, so a reload keeps what was already shown.
 * @param row - the turn row.
 * @param steps - the recorded steps of this turn, in transcript order.
 * @param activeStreamId - the run a reader is watching, when there is one.
 * @returns the turn with its content assembled.
 */
export function hydrateTurn(
  row: TurnTableRow,
  steps: readonly RecordedStep[],
  activeStreamId?: string
): TurnRecord {
  const visibleSteps = visibleStepsForTurn(row.status, steps, activeStreamId);

  const content = {
    id: row.turnId,
    type: row.type,
    createdAt: row.createdAt.getTime(),
    status: row.status,
    ...(row.completedAt === null
      ? {}
      : { completedAt: row.completedAt.getTime() }),
    ...compactDetail(row.detail),
    content: visibleSteps.map((entry) => entry.step),
  } as AgentTurn<AgentToolSet>;

  // `rowId` and `turnId` are both storage identities: the first is the physical
  // key, the second is already mapped to the domain id.
  const record: Omit<TurnTableRow, "rowId" | "turnId"> = {
    sessionId: row.sessionId,
    type: row.type,
    metadata: row.metadata,
    parentId: row.parentId,
    status: row.status,
    detail: row.detail,
    runId: row.runId,
    summary: row.summary,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };

  return { ...record, id: row.turnId, content };
}

/**
 * Drop `null` from `detail`.
 *
 * A SQL migration that built `detail` with `json_object` wrote missing fields as
 * null; an in-memory `AgentTurn` expects the field to be absent, so the read
 * removes them.
 */
export function compactDetail(detail: unknown): TurnDetail {
  if (detail === null || typeof detail !== "object") {
    return {};
  }

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(
    detail as Record<string, unknown>
  )) {
    if (value !== null && value !== undefined) {
      result[key] = value;
    }
  }

  return result as TurnDetail;
}
