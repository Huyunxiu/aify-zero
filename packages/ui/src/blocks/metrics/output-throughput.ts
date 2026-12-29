import { countsTowardBranch, turnMetricsOf } from "@workspace/agent-client";
import type { AgentToolSet, AgentTurn } from "@workspace/agent-client";
import type { ModelEffort } from "@workspace/shared/constants";
import type { LanguageModelUsage } from "ai";

/**
 * The share of one usage's input tokens that the provider served from the
 * cache.
 *
 * A provider that reports no input count has no share, so the caller leaves
 * the reading out instead of drawing a zero.
 * @param usage - the usage to read.
 * @returns the share from 0 to 1, or undefined when no input was counted.
 */
export function cacheHitRateOf(usage: LanguageModelUsage): number | undefined {
  const input = usage.inputTokens;
  const cacheRead = usage.inputTokenDetails?.cacheReadTokens;
  if (input === undefined || input <= 0 || cacheRead === undefined) {
    return undefined;
  }

  return cacheRead / input;
}

/** One Assistant Turn that reported an output speed. */
export type OutputThroughputPoint = {
  /** The number of the turn in the branch, from its first assistant reply. */
  turnNumber: number;
  outputTokensPerSecond: number;
  outputTokens?: number;
  timeToFirstOutputMs?: number;
  model?: string;
  effort?: ModelEffort;
  stepCount: number;
  /** The share of the turn's input tokens that came from the cache. */
  cacheHitRate?: number;
};

/** How many turns the sparkline draws by default. */
export const OUTPUT_THROUGHPUT_POINTS = 20;

/**
 * The recent output speeds of one branch.
 *
 * The branch arrives one page at a time, and the server states how many turns
 * are older than the page. The offset keeps a turn number stable when an older
 * page loads: "Turn 31" names the same reply before and after.
 * @param turns - the loaded branch, oldest first.
 * @param options - the turns older than the loaded page, and the point limit.
 * @returns the last points with a speed, oldest first.
 */
export function outputThroughputPoints(
  turns: readonly AgentTurn<AgentToolSet>[],
  options: { unloadedTurnCount?: number; limit?: number } = {}
): OutputThroughputPoint[] {
  const { limit = OUTPUT_THROUGHPUT_POINTS, unloadedTurnCount = 0 } = options;
  const points: OutputThroughputPoint[] = [];
  let turnNumber = unloadedTurnCount;

  for (const turn of turns) {
    if (!countsTowardBranch(turn)) {
      continue;
    }
    turnNumber += 1;

    const computed = turnMetricsOf(turn).performance;
    const performance = turn.performance ?? computed;
    const rate = performance?.outputTokensPerSecond;
    if (performance === undefined || rate === undefined || rate <= 0) {
      continue;
    }

    const cacheHitRate =
      turn.usage === undefined ? undefined : cacheHitRateOf(turn.usage);
    points.push({
      outputTokensPerSecond: rate,
      ...(turn.usage?.outputTokens === undefined
        ? {}
        : { outputTokens: turn.usage.outputTokens }),
      ...(cacheHitRate === undefined ? {} : { cacheHitRate }),
      ...(performance.timeToFirstOutputMs === undefined
        ? {}
        : { timeToFirstOutputMs: performance.timeToFirstOutputMs }),
      ...(performance.model === undefined ? {} : { model: performance.model }),
      ...(performance.effort === undefined
        ? {}
        : { effort: performance.effort }),
      stepCount: performance.stepCount,
      turnNumber,
    });
  }

  return points.slice(-limit);
}

/**
 * The point a pointer at one fraction of the plot names.
 *
 * The points are evenly spaced, so the nearest one is the turn under the
 * pointer. The nearest wins instead of a hover band, so the selection never
 * falls between two turns.
 * @param points - the drawn points, oldest first.
 * @param fraction - the pointer position across the plot, from 0 to 1.
 * @returns the index of the nearest point, or undefined for no point.
 */
export function nearestThroughputPoint(
  points: readonly OutputThroughputPoint[],
  fraction: number
): number | undefined {
  if (points.length === 0) {
    return undefined;
  }
  if (points.length === 1) {
    return 0;
  }

  const clamped = Math.min(1, Math.max(0, fraction));
  const slot = clamped * (points.length - 1);

  return Math.round(slot);
}

/** The mean output speed of the points, or undefined when there are none. */
export function averageThroughput(
  points: readonly OutputThroughputPoint[]
): number | undefined {
  if (points.length === 0) {
    return undefined;
  }

  return (
    points.reduce((sum, point) => sum + point.outputTokensPerSecond, 0) /
    points.length
  );
}

/** The highest output speed of the points, or undefined when there are none. */
export function peakThroughput(
  points: readonly OutputThroughputPoint[]
): number | undefined {
  let peak: number | undefined;

  for (const point of points) {
    if (peak === undefined || point.outputTokensPerSecond > peak) {
      peak = point.outputTokensPerSecond;
    }
  }

  return peak;
}
