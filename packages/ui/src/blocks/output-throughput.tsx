import { ModelEffort } from "@workspace/shared/constants";
import * as React from "react";
import { useTranslation } from "react-i18next";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  ReferenceDot,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts";

import { ChartContainer } from "../components/chart";
import type { ChartConfig } from "../components/chart";
import { averageThroughput } from "../lib/output-throughput";
import type { OutputThroughputPoint } from "../lib/output-throughput";
import {
  formatCount,
  formatPercent,
  formatRate,
  useMetricsLocale,
} from "./metrics-breakdown";
import { formatDuration } from "./tool-step";

/** One turn in the data that the chart draws. */
type ChartPoint = {
  turnNumber: number;
  speed: number;
  cache: number | null;
};

/** The top of the speed axis, kept above zero so a flat line has a place. */
function scaleOf(points: readonly OutputThroughputPoint[]): number {
  return Math.max(1, ...points.map((point) => point.outputTokensPerSecond));
}

/**
 * The index that a tooltip state names.
 * @param index - the active tooltip index from Recharts.
 * @param length - the number of drawn points.
 * @returns the index when it names a point, or undefined.
 */
function pointIndex(index: unknown, length: number): number | undefined {
  const value = typeof index === "string" ? Number(index) : index;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value >= length
  ) {
    return undefined;
  }

  return value;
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
  const washBase = React.useId().replaceAll(":", "");
  const washId = `throughput-wash-${washBase}`;
  const cacheWashId = `throughput-cache-wash-${washBase}`;
  const [hovered, setHovered] = React.useState<number | undefined>();
  const lastIndex = points.length - 1;
  const selectedIndex = Math.min(hovered ?? lastIndex, lastIndex);
  const selected = points[selectedIndex];
  const average = averageThroughput(points);
  const scale = scaleOf(points);

  if (points.length < 2 || selected === undefined || average === undefined) {
    return null;
  }

  const data: ChartPoint[] = points.map((point) => ({
    turnNumber: point.turnNumber,
    speed: point.outputTokensPerSecond,
    cache: point.cacheHitRate ?? null,
  }));
  const hasCache = points.some((point) => point.cacheHitRate !== undefined);
  const chartConfig = {
    speed: {
      label: t("metrics.performance.outputSpeed"),
      color: "var(--chart-1)",
    },
    cache: {
      label: t("metrics.statistics.cacheHit"),
      color: "var(--chart-2)",
    },
  } satisfies ChartConfig;

  const pick = (index: unknown): void => {
    const next = pointIndex(index, points.length);
    if (next === undefined) {
      return;
    }
    setHovered(next);
  };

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
      <figure aria-label={t("metrics.statistics.chart")} className="m-0">
        <ChartContainer
          className="aspect-auto h-10 w-full"
          config={chartConfig}
          initialDimension={{ width: 320, height: 40 }}
        >
          <ComposedChart
            data={data}
            margin={{ top: 3.5, right: 4, bottom: 3.5, left: 4 }}
            onMouseLeave={() => setHovered(undefined)}
            onMouseMove={(state) => pick(state.activeTooltipIndex)}
          >
            <defs>
              <linearGradient id={washId} x1="0" x2="0" y1="0" y2="1">
                <stop
                  offset="0%"
                  stopColor="var(--chart-1)"
                  stopOpacity="0.3"
                />
                <stop
                  offset="100%"
                  stopColor="var(--chart-1)"
                  stopOpacity="0"
                />
              </linearGradient>
              <linearGradient id={cacheWashId} x1="0" x2="0" y1="0" y2="1">
                <stop
                  offset="0%"
                  stopColor="var(--chart-2)"
                  stopOpacity="0.3"
                />
                <stop
                  offset="100%"
                  stopColor="var(--chart-2)"
                  stopOpacity="0"
                />
              </linearGradient>
            </defs>
            <CartesianGrid
              stroke="var(--border)"
              strokeOpacity={0.5}
              vertical={false}
            />
            <XAxis dataKey="turnNumber" hide />
            <YAxis domain={[0, scale]} hide yAxisId="speed" />
            <YAxis domain={[0, 1]} hide orientation="right" yAxisId="cache" />
            <Area
              dataKey="speed"
              dot={false}
              fill={`url(#${washId})`}
              fillOpacity={1}
              isAnimationActive={false}
              stroke="var(--chart-1)"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.5}
              type="monotone"
              yAxisId="speed"
            />
            {hasCache ? (
              <Area
                connectNulls
                dataKey="cache"
                dot={false}
                fill={`url(#${cacheWashId})`}
                fillOpacity={1}
                isAnimationActive={false}
                stroke="var(--chart-2)"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                type="monotone"
                yAxisId="cache"
              />
            ) : null}
            <ReferenceLine
              stroke="var(--border)"
              strokeDasharray="3 3"
              strokeWidth={1}
              y={average}
              yAxisId="speed"
            />
            <ReferenceLine
              stroke="var(--border)"
              strokeWidth={1}
              x={selected.turnNumber}
              yAxisId="speed"
            />
            <ReferenceDot
              fill="var(--popover)"
              r={2.5}
              stroke="var(--chart-1)"
              strokeWidth={1.5}
              x={selected.turnNumber}
              y={selected.outputTokensPerSecond}
              yAxisId="speed"
            />
            {selected.cacheHitRate === undefined ? null : (
              <ReferenceDot
                fill="var(--popover)"
                r={2.5}
                stroke="var(--chart-2)"
                strokeWidth={1.5}
                x={selected.turnNumber}
                y={selected.cacheHitRate}
                yAxisId="cache"
              />
            )}
          </ComposedChart>
        </ChartContainer>
      </figure>
      <div className="flex items-center justify-between gap-3 text-muted-foreground text-xs">
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="size-1.5 rounded-full bg-chart-1"
          />
          {t("metrics.statistics.legendSpeed")}
        </span>
        {hasCache ? (
          <span className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="size-1.5 rounded-full bg-chart-2"
            />
            {t("metrics.statistics.legendCache")}
          </span>
        ) : null}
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
