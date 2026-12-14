import { ModelEffort } from "@workspace/shared/constants";
import * as React from "react";
import { useTranslation } from "react-i18next";

import {
  averageThroughput,
  nearestThroughputPoint,
} from "../lib/output-throughput";
import type { OutputThroughputPoint } from "../lib/output-throughput";
import {
  formatPercent,
  formatRate,
  formatCount,
  useMetricsLocale,
} from "./metrics-breakdown";
import { formatDuration } from "./tool-step";

/** The plot box. The width is stretched to the card; the height stays fixed. */
const WIDTH = 300;
const HEIGHT = 48;
const PAD_X = 3;
const PAD_Y = 5;

type Plotted = {
  x: number;
  y: number;
  point: OutputThroughputPoint;
};

/** The top of the speed axis, kept above zero so a flat line has a place. */
function scaleOf(points: readonly OutputThroughputPoint[]): number {
  return Math.max(1, ...points.map((point) => point.outputTokensPerSecond));
}

/**
 * The drawn points of one chart.
 *
 * The speed axis starts at zero, so the height of a point means the same thing
 * from one reading to the next.
 * @param points - the turns to draw, oldest first.
 * @param scale - the top of the axis.
 * @returns the points in plot coordinates.
 */
function plotPoints(
  points: readonly OutputThroughputPoint[],
  scale: number
): Plotted[] {
  const usableWidth = WIDTH - PAD_X * 2;
  const usableHeight = HEIGHT - PAD_Y * 2;
  const step = points.length > 1 ? usableWidth / (points.length - 1) : 0;

  return points.map((point, index) => ({
    point,
    x: PAD_X + step * index,
    y: PAD_Y + usableHeight * (1 - point.outputTokensPerSecond / scale),
  }));
}

/** A smooth curve through the drawn points, as a path command. */
function curvePath(plotted: readonly { x: number; y: number }[]): string {
  const [first] = plotted;
  if (first === undefined) {
    return "";
  }

  let path = `M ${first.x} ${first.y}`;
  for (let index = 1; index < plotted.length; index += 1) {
    const previous = plotted[index - 1];
    const current = plotted[index];
    if (previous === undefined || current === undefined) {
      continue;
    }
    const middle = (previous.x + current.x) / 2;
    path += ` C ${middle} ${previous.y}, ${middle} ${current.y}, ${current.x} ${current.y}`;
  }

  return path;
}

/** The same curve, closed to the floor of the box for the area wash. */
function areaPath(plotted: readonly Plotted[]): string {
  const [first] = plotted;
  const last = plotted.at(-1);
  if (first === undefined || last === undefined) {
    return "";
  }

  return `${curvePath(plotted)} L ${last.x} ${HEIGHT} L ${first.x} ${HEIGHT} Z`;
}

/** The share of the cache on a full-height scale, from 0 to 1. */
function cacheY(rate: number): number {
  const clamped = Math.min(1, Math.max(0, rate));

  return PAD_Y + (HEIGHT - PAD_Y * 2) * (1 - clamped);
}

/**
 * The cache hit rate of each turn that reported one, in plot coordinates.
 *
 * The share has its own axis from 0 to 1, so the line shows how much of the
 * prompt the cache held without sharing the speed scale.
 * @param points - the turns to draw, oldest first.
 * @param plotted - the speed points, which fix each turn's x.
 * @returns one point per turn with a rate.
 */
function cachePointsOf(
  points: readonly OutputThroughputPoint[],
  plotted: readonly Plotted[]
): { x: number; y: number }[] {
  const result: { x: number; y: number }[] = [];
  for (const [index, point] of points.entries()) {
    const position = plotted[index];
    if (position === undefined || point.cacheHitRate === undefined) {
      continue;
    }
    result.push({ x: position.x, y: cacheY(point.cacheHitRate) });
  }

  return result;
}

/**
 * The recent output speed of the branch, as a card and a small chart.
 *
 * The chart answers "is the model getting slower" without a second screen: the
 * pointer picks a turn and the header names it. The card keeps the latest turn
 * selected when the pointer leaves, so the reader never loses the reading.
 * @param points - the turns to draw, oldest first.
 */
export const OutputThroughputSparkline = ({
  points,
}: {
  points: readonly OutputThroughputPoint[];
}) => {
  const { t } = useTranslation();
  const locale = useMetricsLocale();
  // The wash fades to nothing, so the chart has no hard edge under the line.
  const washId = `throughput-wash-${React.useId().replaceAll(":", "")}`;
  const [hovered, setHovered] = React.useState<number | undefined>();
  const lastIndex = points.length - 1;
  const selectedIndex = Math.min(hovered ?? lastIndex, lastIndex);
  const selected = points[selectedIndex];
  const average = averageThroughput(points);
  const scale = scaleOf(points);
  const plotted = plotPoints(points, scale);
  const active = plotted[selectedIndex];

  if (points.length < 2 || selected === undefined || average === undefined) {
    return null;
  }

  const cachePlotted = cachePointsOf(points, plotted);
  const activeCache =
    selected.cacheHitRate === undefined || active === undefined
      ? undefined
      : { x: active.x, y: cacheY(selected.cacheHitRate) };

  const pick = (event: React.PointerEvent<SVGRectElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) {
      return;
    }
    setHovered(
      nearestThroughputPoint(points, (event.clientX - rect.left) / rect.width)
    );
  };

  const averageY = PAD_Y + (HEIGHT - PAD_Y * 2) * (1 - average / scale);
  const effort =
    selected.effort === undefined || selected.effort === ModelEffort.Default
      ? undefined
      : selected.effort;

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
        <span className="text-muted-foreground">
          {t("metrics.context.breakdown.turn", {
            number: formatCount(selected.turnNumber, locale),
          })}
        </span>
        <span className="font-medium">
          {t("metrics.performance.tokensPerSecond", {
            rate: formatRate(selected.outputTokensPerSecond, locale),
          })}
          {selected.cacheHitRate === undefined ? null : (
            <span className="text-muted-foreground">
              {" · "}
              {formatPercent(selected.cacheHitRate, locale)}
            </span>
          )}
        </span>
      </div>
      {selected.model === undefined && effort === undefined ? null : (
        <div className="flex items-baseline justify-between gap-2 text-xs">
          <span className="truncate">{selected.model}</span>
          {effort === undefined ? null : (
            <span className="shrink-0 text-muted-foreground">
              {t(`modelEffort.values.${effort}`)}
            </span>
          )}
        </div>
      )}
      <svg
        aria-label={t("metrics.statistics.chart")}
        className="h-12 w-full"
        preserveAspectRatio="none"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      >
        <defs>
          <linearGradient
            gradientUnits="userSpaceOnUse"
            id={washId}
            x1="0"
            x2="0"
            y1={PAD_Y}
            y2={HEIGHT}
          >
            <stop offset="0%" stopColor="var(--chart-1)" stopOpacity="0.3" />
            <stop offset="100%" stopColor="var(--chart-1)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={areaPath(plotted)} fill={`url(#${washId})`} />
        <path
          d={curvePath(plotted)}
          fill="none"
          stroke="var(--chart-1)"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
        {cachePlotted.length < 2 ? null : (
          <path
            d={curvePath(cachePlotted)}
            fill="none"
            stroke="var(--chart-2)"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        )}
        <line
          stroke="var(--border)"
          strokeDasharray="3 3"
          strokeWidth="1"
          x1={PAD_X}
          x2={WIDTH - PAD_X}
          y1={averageY}
          y2={averageY}
        />
        {active === undefined ? null : (
          <>
            <line
              stroke="var(--border)"
              strokeWidth="1"
              x1={active.x}
              x2={active.x}
              y1={PAD_Y}
              y2={HEIGHT - PAD_Y}
            />
            <circle
              cx={active.x}
              cy={active.y}
              fill="var(--popover)"
              r="2.5"
              stroke="var(--chart-1)"
              strokeWidth="1.5"
            />
            {activeCache === undefined ? null : (
              <circle
                cx={activeCache.x}
                cy={activeCache.y}
                fill="var(--popover)"
                r="2.5"
                stroke="var(--chart-2)"
                strokeWidth="1.5"
              />
            )}
          </>
        )}
        <rect
          fill="transparent"
          height={HEIGHT}
          onPointerLeave={() => setHovered(undefined)}
          onPointerMove={pick}
          width={WIDTH}
          x="0"
          y="0"
        />
      </svg>
      <div className="flex items-center justify-between gap-3 text-muted-foreground text-xs">
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="size-1.5 rounded-full bg-chart-1"
          />
          {t("metrics.statistics.legendSpeed")}
        </span>
        {cachePlotted.length === 0 ? null : (
          <span className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="size-1.5 rounded-full bg-chart-2"
            />
            {t("metrics.statistics.legendCache")}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-muted-foreground text-xs tabular-nums">
        {selected.outputTokens === undefined ? null : (
          <span>
            {t("metrics.performance.outputTokens", {
              tokens: formatCount(selected.outputTokens, locale),
            })}
          </span>
        )}
        {selected.timeToFirstOutputMs === undefined ? null : (
          <span>
            {t("metrics.performance.firstOutput")}{" "}
            {formatDuration(selected.timeToFirstOutputMs)}
          </span>
        )}
        {selected.stepCount > 1 && (
          <span className="rounded-sm bg-secondary px-1 text-secondary-foreground">
            {t("metrics.turn.steps", { count: selected.stepCount })}
          </span>
        )}
      </div>
    </div>
  );
};
