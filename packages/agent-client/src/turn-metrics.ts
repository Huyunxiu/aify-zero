import type { ModelEffort } from "@workspace/shared/constants";
import type { LanguageModelUsage, ToolSet } from "ai";
import { addLanguageModelUsage } from "ai/internal";

import type { AgentToolSet } from "./tool-contracts";
import type { AgentAssistantStep, AgentStep, AgentTurn } from "./types";

/**
 * The work of one Assistant Turn in time.
 *
 * It describes the model calls that the turn kept, not the turn's wall time
 * alone: the total sits beside the model and tool shares so a reader can tell
 * which one carried the latency. A build that cannot time a turn writes none.
 */
export type TurnPerformance = {
  /** End-to-end wall time of the turn. */
  durationMs: number;
  /** Active AI duration after excluding human approval or questionnaire wait. */
  activeDurationMs?: number;
  /** Total time spent waiting on Operator approval or questionnaire answers. */
  waitTimeMs?: number;
  /** Time the model spent answering, summed over the counted steps. */
  modelTimeMs: number;
  /** Time the tools spent running, summed over the counted steps. */
  toolTimeMs: number;
  /** Wall-clock span spent inside concurrent tool batches. */
  toolWallTimeMs?: number;
  /** Time to the first output of the first counted step. */
  timeToFirstOutputMs?: number;
  /**
   * The sum of each step's output duration.
   *
   * It is the denominator of `outputTokensPerSecond`, so a multi-step turn
   * weights each step by the time it streamed, not by the number of steps.
   */
  outputStreamMs?: number;
  /** Weighted output rate over `outputStreamMs`. */
  outputTokensPerSecond?: number;
  /** Average milliseconds per output token (TPOT, aligned with OTel GenAI). */
  timePerOutputTokenMs?: number;
  /** The number of completed assistant steps, the model calls the turn kept. */
  stepCount: number;
  /** The model of the last counted step. */
  model?: string;
  /** The effort the last counted step asked for, when it asked for one. */
  effort?: ModelEffort;
};

/** The header facts of one turn that the record stores. */
export type TurnMetrics = {
  usage?: LanguageModelUsage;
  performance?: TurnPerformance;
  contextTokens?: number;
};

/**
 * The token footprint one turn left, and when it became true.
 *
 * The time is part of the fact: a footprint from an older moment must not
 * replace a newer one, and two readers that pick the newest need the same
 * clock. A compaction states its own time, because the summary replaces the
 * history when it finishes, not when its step began.
 */
export type ContextFootprint = {
  at: number;
  tokens: number;
};

/**
 * The cumulative facts of one branch: the whole session, or its older pages.
 *
 * The sums stay raw so a merge is exact: a paginated reader adds an older
 * segment to a newer one and the result is the same as one pass over the whole
 * branch. A derived value — the weighted output rate — is recomputed after
 * every merge.
 */
export type BranchMetrics = {
  usage?: LanguageModelUsage;
  durationMs: number;
  waitTimeMs?: number;
  modelTimeMs: number;
  toolTimeMs: number;
  toolWallTimeMs?: number;
  outputStreamMs: number;
  outputTokensPerSecond?: number;
  stepCount: number;
  turnCount: number;
  ttftSumMs: number;
  ttftCount: number;
};

/** A branch that holds no counted turn yet. */
export function emptyBranchMetrics(): BranchMetrics {
  return {
    durationMs: 0,
    modelTimeMs: 0,
    toolTimeMs: 0,
    outputStreamMs: 0,
    stepCount: 0,
    turnCount: 0,
    ttftSumMs: 0,
    ttftCount: 0,
  };
}

/**
 * The token count one usage object reports, in the reading the interface uses.
 *
 * A provider may report input and output without a total, so the two are added
 * when the total is absent. No count at all is not zero: it says the provider
 * reported nothing.
 * @param usage - one usage object, or none.
 * @returns the count, or `undefined` when the object reported no token count.
 */
export function totalTokensOf(usage?: LanguageModelUsage): number | undefined {
  if (usage === undefined) {
    return undefined;
  }
  if (usage.totalTokens !== undefined) {
    return usage.totalTokens;
  }
  if (usage.inputTokens === undefined && usage.outputTokens === undefined) {
    return undefined;
  }
  return (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
}

/**
 * The completed assistant steps of a turn.
 *
 * Only a completed model call counts. A `session.title` or `compaction` step is
 * another job in the same turn, a step that still streams has spent nothing
 * final yet, and a failed attempt belongs to the retry that replaced it.
 * @param turn - one turn, of any type.
 * @returns its completed assistant steps, in order.
 */
export function completedAssistantSteps<TOOLS extends ToolSet = AgentToolSet>(
  turn: AgentTurn<TOOLS>
): AgentAssistantStep<TOOLS>[] {
  const steps: AgentStep<TOOLS>[] = [...turn.content];

  return steps.filter(
    (step): step is AgentAssistantStep<TOOLS> =>
      step.type === "assistant" && step.status === "done"
  );
}

/**
 * The time one step spent streaming its output.
 *
 * The provider library reports the rate and the token count, not the duration,
 * so the duration is read back from them. A step that did not stream has no
 * start point to measure, and its model request time is the effective
 * denominator: the tool time of that step is not output time.
 * @param step - one completed assistant step.
 * @returns the output duration, or `undefined` when the step reported no output.
 */
function stepOutputStreamMs(
  step: AgentAssistantStep<ToolSet>
): number | undefined {
  const performance = step.metadata?.performance;
  if (performance === undefined) {
    return undefined;
  }

  const outputTokens = step.usage?.outputTokens ?? 0;
  if (outputTokens <= 0) {
    return undefined;
  }

  const streamRate = performance.outputTokensPerSecond;
  if (isFiniteNumber(streamRate) && streamRate > 0) {
    return (outputTokens / streamRate) * 1000;
  }

  return isFiniteNumber(performance.responseTimeMs)
    ? performance.responseTimeMs
    : undefined;
}

/** Whether a reported value is a number this build can add. */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** A reported value, or zero when the provider did not report one. */
function finiteOrZero(value: unknown): number {
  return isFiniteNumber(value) ? value : 0;
}

/** The output rate of one aggregate, or `undefined` when it has no output. */
function outputRateOf(
  usage: LanguageModelUsage | undefined,
  outputStreamMs: number
): number | undefined {
  const outputTokens = usage?.outputTokens ?? 0;
  if (outputTokens <= 0 || outputStreamMs <= 0) {
    return undefined;
  }

  return outputTokens / (outputStreamMs / 1000);
}

/** Sum human approval wait spans recorded on tool parts of one step. */
function approvalWaitOf(step: AgentAssistantStep<ToolSet>): number {
  const ranges: [number, number][] = [];
  for (const part of step.content) {
    if (!("approval" in part) || part.approval === undefined) {
      continue;
    }
    const { createdAt, approvedAt, isAutomatic } = part.approval;
    if (
      isAutomatic === true ||
      !isFiniteNumber(createdAt) ||
      !isFiniteNumber(approvedAt) ||
      approvedAt <= createdAt
    ) {
      continue;
    }
    ranges.push([createdAt, approvedAt]);
  }
  if (ranges.length === 0) {
    return 0;
  }
  ranges.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let [curStart, curEnd] = ranges[0]!;
  for (let i = 1; i < ranges.length; i += 1) {
    const [nextStart, nextEnd] = ranges[i]!;
    if (nextStart <= curEnd) {
      curEnd = Math.max(curEnd, nextEnd);
    } else {
      total += curEnd - curStart;
      curStart = nextStart;
      curEnd = nextEnd;
    }
  }
  return total + (curEnd - curStart);
}

/** The sum of every tool call duration a step reported. */
function toolTimeOf(step: AgentAssistantStep<ToolSet>): number {
  const performance = step.metadata?.performance;
  if (performance === undefined) {
    return 0;
  }

  let total = 0;
  for (const duration of Object.values(performance.toolExecutionMs ?? {})) {
    total += finiteOrZero(duration);
  }

  return total;
}

/** Wall-clock duration of one step's tool batch, falling back to max single tool duration. */
function toolWallTimeOf(step: AgentAssistantStep<ToolSet>): number {
  const perf = step.metadata?.performance;
  if (perf === undefined) {
    return 0;
  }
  if (isFiniteNumber(perf.toolWallTimeMs)) {
    return Math.max(0, perf.toolWallTimeMs);
  }
  let maxDuration = 0;
  for (const duration of Object.values(perf.toolExecutionMs ?? {})) {
    maxDuration = Math.max(maxDuration, finiteOrZero(duration));
  }
  return maxDuration;
}

/**
 * The token footprint one turn left in the context window.
 *
 * The newest of two facts wins: the last completed model call states the prompt
 * it read plus the answer it wrote, and a compaction states the size of the
 * summary that replaced the history. The marker may not be on the first screen,
 * so the turn settles the number and a reader trusts the header.
 * @param turn - one turn, of any type.
 * @returns the footprint and when it became true, or `undefined`.
 */
export function contextFootprintOf<TOOLS extends ToolSet = AgentToolSet>(
  turn: AgentTurn<TOOLS>
): ContextFootprint | undefined {
  let footprint: ContextFootprint | undefined;

  for (const step of completedAssistantSteps(turn)) {
    const tokens = totalTokensOf(step.usage);
    if (
      tokens !== undefined &&
      (footprint === undefined || step.createdAt >= footprint.at)
    ) {
      footprint = { at: step.createdAt, tokens };
    }
  }

  for (const step of turn.content) {
    if (step.type !== "compaction") {
      continue;
    }
    const record = step.content.find(
      (part) => part.type === "compaction"
    )?.record;
    if (
      record &&
      (footprint === undefined || record.createdAt >= footprint.at)
    ) {
      footprint = { at: record.createdAt, tokens: record.tokensAfter };
    }
  }

  return footprint;
}

/**
 * Reduce one turn to its Turn Usage, Turn Performance, and Context Occupancy.
 *
 * It reads the steps the turn already holds, so a turn resumed after an answer
 * adds its earlier steps to the same total, and a rebuild from the Session Event
 * Log reaches the same result. The Context Occupancy is the footprint of the
 * newer of the last model call and the last compaction: after a compaction the
 * next call reads the summary, and the marker may not be on the first screen.
 * @param turn - one turn, of any type.
 * @returns the cumulative usage, the performance, and the footprint.
 */
export function turnMetricsOf<TOOLS extends ToolSet = AgentToolSet>(
  turn: AgentTurn<TOOLS>
): TurnMetrics {
  const steps = completedAssistantSteps(turn);

  let usage: LanguageModelUsage | undefined;
  let durationMs = 0;
  let waitTimeMs = 0;
  let modelTimeMs = 0;
  let toolTimeMs = 0;
  let toolWallTimeMs = 0;
  let outputStreamMs = 0;
  let model: string | undefined;
  let effort: ModelEffort | undefined;
  let timedSteps = 0;

  for (const step of steps) {
    waitTimeMs += approvalWaitOf(step);
    const performance = step.metadata?.performance;
    // A provider that does not time a step reports no numbers to split, and the
    // section is left out rather than drawn from zeros.
    if (performance !== undefined && isFiniteNumber(performance.stepTimeMs)) {
      timedSteps += 1;
      durationMs += performance.stepTimeMs;
      modelTimeMs += finiteOrZero(performance.responseTimeMs);
      toolTimeMs += toolTimeOf(step);
      toolWallTimeMs += toolWallTimeOf(step);
      outputStreamMs += stepOutputStreamMs(step) ?? 0;
    }

    if (step.usage !== undefined) {
      usage =
        usage === undefined
          ? step.usage
          : addLanguageModelUsage(usage, step.usage);
    }

    ({ model } = step.request);
    ({ effort } = step.request);
  }

  if (totalTokensOf(usage) === undefined) {
    usage = undefined;
  }

  // The first step is the first output of the turn: its wait is the one the
  // reader waited through. A later step starts after text is already on screen.
  const firstTiming = steps[0]?.metadata?.performance;
  const timeToFirstOutputMs =
    firstTiming !== undefined && isFiniteNumber(firstTiming.timeToFirstOutputMs)
      ? firstTiming.timeToFirstOutputMs
      : undefined;
  const footprint = contextFootprintOf(turn);
  const outputRate = outputRateOf(usage, outputStreamMs);
  const totalWallMs =
    turn.completedAt === undefined
      ? durationMs
      : Math.max(0, turn.completedAt - turn.createdAt);
  const clampedWaitMs = Math.min(totalWallMs, Math.max(0, waitTimeMs));
  const activeDurationMs = Math.max(0, totalWallMs - clampedWaitMs);
  const outputTokens = usage?.outputTokens ?? 0;
  const timePerOutputTokenMs =
    outputTokens > 0 && outputStreamMs > 0
      ? outputStreamMs / outputTokens
      : undefined;
  const performance: TurnPerformance | undefined =
    steps.length === 0 || timedSteps === 0
      ? undefined
      : {
          durationMs: totalWallMs,
          ...(clampedWaitMs > 0
            ? { activeDurationMs, waitTimeMs: clampedWaitMs }
            : {}),
          modelTimeMs,
          toolTimeMs,
          ...(toolWallTimeMs > 0 && toolWallTimeMs !== toolTimeMs
            ? { toolWallTimeMs }
            : {}),
          ...(timeToFirstOutputMs === undefined ? {} : { timeToFirstOutputMs }),
          ...(outputStreamMs > 0 ? { outputStreamMs } : {}),
          ...(outputRate === undefined
            ? {}
            : { outputTokensPerSecond: outputRate }),
          ...(timePerOutputTokenMs === undefined
            ? {}
            : { timePerOutputTokenMs }),
          stepCount: steps.length,
          ...(model === undefined ? {} : { model }),
          ...(effort === undefined ? {} : { effort }),
        };

  return {
    ...(usage === undefined ? {} : { usage }),
    ...(performance === undefined ? {} : { performance }),
    ...(footprint === undefined ? {} : { contextTokens: footprint.tokens }),
  };
}

/** The contribution of one turn's header facts to a branch accumulator. */
function contributionOf(turn: TurnMetrics): BranchMetrics {
  const { usage, performance } = turn;
  const outputStreamMs = performance?.outputStreamMs ?? 0;
  const timeToFirstOutputMs = performance?.timeToFirstOutputMs;

  const waitTimeMs = performance?.waitTimeMs ?? 0;
  const toolWallTimeMs =
    performance?.toolWallTimeMs ?? performance?.toolTimeMs ?? 0;

  return {
    ...(usage === undefined ? {} : { usage }),
    durationMs: performance?.durationMs ?? 0,
    ...(waitTimeMs > 0 ? { waitTimeMs } : {}),
    modelTimeMs: performance?.modelTimeMs ?? 0,
    toolTimeMs: performance?.toolTimeMs ?? 0,
    ...(toolWallTimeMs > 0 && toolWallTimeMs !== (performance?.toolTimeMs ?? 0)
      ? { toolWallTimeMs }
      : {}),
    outputStreamMs,
    stepCount: performance?.stepCount ?? 0,
    turnCount: 1,
    ttftSumMs: timeToFirstOutputMs ?? 0,
    ttftCount: timeToFirstOutputMs === undefined ? 0 : 1,
    ...outputRateField(usage, outputStreamMs),
  };
}

function outputRateField(
  usage: LanguageModelUsage | undefined,
  outputStreamMs: number
): { outputTokensPerSecond?: number } {
  const rate = outputRateOf(usage, outputStreamMs);

  return rate === undefined ? {} : { outputTokensPerSecond: rate };
}

/** Add two usage objects, keeping "not reported" apart from a real zero. */
function addUsage(
  left: LanguageModelUsage | undefined,
  right: LanguageModelUsage | undefined
): LanguageModelUsage | undefined {
  if (left === undefined) {
    return right;
  }
  if (right === undefined) {
    return left;
  }

  return addLanguageModelUsage(left, right);
}

/**
 * Add one turn's header facts to a branch accumulator.
 *
 * The caller decides whether the turn counts: a settled assistant turn adds,
 * and a user or compaction turn does not.
 * @param metrics - the accumulator so far.
 * @param turn - the header facts of one turn.
 * @returns a new accumulator.
 */
export function addTurnToBranchMetrics(
  metrics: BranchMetrics,
  turn: TurnMetrics
): BranchMetrics {
  if (turn.usage === undefined && turn.performance === undefined) {
    return metrics;
  }

  return mergeBranchMetrics(metrics, contributionOf(turn));
}

/**
 * Merge two branch segments.
 *
 * The sums add, and the output rate is recomputed from the merged output and
 * duration, so the result is the same as one pass over both segments. This is
 * what keeps a paginated session total exact.
 * @param left - one segment.
 * @param right - the other segment.
 * @returns the merged accumulator.
 */
export function mergeBranchMetrics(
  left: BranchMetrics,
  right: BranchMetrics
): BranchMetrics {
  const usage = addUsage(left.usage, right.usage);
  const outputStreamMs = left.outputStreamMs + right.outputStreamMs;

  const waitTimeMs = (left.waitTimeMs ?? 0) + (right.waitTimeMs ?? 0);
  const toolWallTimeMs =
    (left.toolWallTimeMs ?? left.toolTimeMs) +
    (right.toolWallTimeMs ?? right.toolTimeMs);
  const toolTimeMs = left.toolTimeMs + right.toolTimeMs;

  return {
    ...(usage === undefined ? {} : { usage }),
    durationMs: left.durationMs + right.durationMs,
    ...(waitTimeMs > 0 ? { waitTimeMs } : {}),
    modelTimeMs: left.modelTimeMs + right.modelTimeMs,
    toolTimeMs,
    ...(toolWallTimeMs > 0 && toolWallTimeMs !== toolTimeMs
      ? { toolWallTimeMs }
      : {}),
    outputStreamMs,
    stepCount: left.stepCount + right.stepCount,
    turnCount: left.turnCount + right.turnCount,
    ttftSumMs: left.ttftSumMs + right.ttftSumMs,
    ttftCount: left.ttftCount + right.ttftCount,
    ...outputRateField(usage, outputStreamMs),
  };
}

/**
 * Whether one turn counts toward a branch total.
 *
 * Only a settled assistant turn counts: a user or compaction turn holds no
 * spend of its own, and a turn that still streams would change under the reader.
 * @param turn - one turn, or a row that names its type and status.
 * @returns true when the turn adds to the totals.
 */
export function countsTowardBranch(turn: {
  type: string;
  status: string;
}): boolean {
  return turn.type === "assistant" && turn.status !== "streaming";
}

/**
 * Reduce every settled assistant turn of a branch.
 *
 * A turn that still streams is not settled: its numbers would change under the
 * reader, and the sum of the screen would not match the record.
 * @param turns - the branch, oldest first.
 * @returns the cumulative usage and performance of the branch.
 */
export function branchMetricsOf(turns: readonly AgentTurn[]): BranchMetrics {
  let metrics = emptyBranchMetrics();

  for (const turn of turns) {
    if (!countsTowardBranch(turn)) {
      continue;
    }

    metrics = addTurnToBranchMetrics(metrics, turn);
  }

  return metrics;
}

/**
 * One fact that states how full the window is, and when it was true.
 *
 * `rank` breaks a tie: a compaction states the footprint of the prompt it made,
 * so it beats a model answer stamped with the same moment.
 */
type FootprintFact = {
  at: number;
  tokens: number;
  rank: number;
};

const RANK_ANSWER = 0;
const RANK_COMPACTION = 1;

/** Keep the newer footprint, and the stronger one when the times are equal. */
function newerFootprint(
  current: FootprintFact | undefined,
  candidate: FootprintFact
): FootprintFact {
  if (current === undefined) {
    return candidate;
  }
  if (candidate.at > current.at) {
    return candidate;
  }
  if (candidate.at === current.at && candidate.rank > current.rank) {
    return candidate;
  }

  return current;
}

/**
 * The token count that the context ring shows for the next prompt.
 *
 * A settled assistant turn's header is the authority: it stated the footprint
 * when the turn ended, and a reader may hold only the steps the first screen
 * needs. A turn without a header — one that still runs, one saved before the
 * header held a footprint, or a compaction — is reduced from the steps it
 * holds. The newest fact across the branch wins. The server and the interface
 * read this one rule, so the breakdown reconciles to the same total the ring
 * draws.
 * @param turns - the loaded branch, oldest first.
 * @returns the footprint of the next prompt, or 0 when nothing reports one.
 */
export function contextUsedTokens(
  turns: readonly AgentTurn<AgentToolSet>[]
): number {
  let footprint: FootprintFact | undefined;

  for (const turn of turns) {
    if (turn.type === "user") {
      continue;
    }

    const settled = turn.status !== "streaming";
    const stored =
      turn.type === "assistant" && settled ? turn.contextTokens : undefined;
    const computed =
      stored === undefined ? contextFootprintOf(turn) : undefined;
    const tokens = stored ?? computed?.tokens;

    // A zero count says nothing about the prompt: it is not a footprint.
    if (tokens === undefined || tokens <= 0) {
      continue;
    }

    footprint = newerFootprint(footprint, {
      at:
        stored === undefined
          ? (computed?.at ?? turn.createdAt)
          : (turn.completedAt ?? turn.createdAt),
      rank: turn.type === "compaction" ? RANK_COMPACTION : RANK_ANSWER,
      tokens,
    });
  }

  return footprint?.tokens ?? 0;
}

/**
 * The totals of a whole branch from the two parts a reader holds.
 *
 * A transcript arrives one page at a time, and the server states the totals of
 * the turns older than the page it returns. The reader adds those totals to the
 * turns it holds, so the sum covers the branch without reading a turn twice.
 * @param unloaded - the totals of the turns older than the loaded page, when the
 * server states them.
 * @param turns - the turns the reader holds, oldest first.
 * @returns the cumulative usage and performance of the branch.
 */
export function sessionMetricsOf(
  unloaded: BranchMetrics | undefined,
  turns: readonly AgentTurn[]
): BranchMetrics {
  return mergeBranchMetrics(
    unloaded ?? emptyBranchMetrics(),
    branchMetricsOf(turns)
  );
}
