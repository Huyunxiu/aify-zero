import type {
  AgentToolSet,
  AgentTurn,
  BranchMetrics,
} from "@workspace/agent-client";
import { totalTokensOf } from "@workspace/agent-client";
import { GaugeIcon } from "@workspace/ui/icons";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "../../components/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../../components/tooltip";
import {
  formatCompactTokenCount,
  formatCount,
  formatPercent,
  formatRate,
  useMetricsLocale,
} from "../metrics/metrics-breakdown";
import {
  cacheHitRateOf,
  outputThroughputPoints,
  peakThroughput,
} from "../metrics/output-throughput";
import { OutputThroughputSparkline } from "../metrics/output-throughput-chart";
import { formatDuration } from "../transcript/tool-step";

export type SessionStatisticsProps = {
  /** The cumulative facts of the branch, inherited turns included. */
  metrics: BranchMetrics;
  /** The selected Model's name; absent leaves it out of the header. */
  modelName?: string;
  /** Opens the session's Trace View in the panel. */
  onOpenTrace?: () => void;
  /** The loaded branch, for the recent output speeds. */
  turns?: readonly AgentTurn<AgentToolSet>[];
  /** The settled Assistant Turns older than the loaded page. */
  unloadedTurnCount?: number;
};

/** Whether a settled turn reported time, which every performance read needs. */
const hasPerformance = (metrics: BranchMetrics): boolean =>
  metrics.stepCount > 0;

/** One row of the statistics: a quiet label and its value. */
const Row = ({ label, value }: { label: string; value: string }) => (
  <div className="flex items-center justify-between gap-3 text-sm tabular-nums">
    <span className="text-muted-foreground">{label}</span>
    <span>{value}</span>
  </div>
);

/**
 * The body of the Composer's statistics Popover.
 *
 * One list answers what the branch spent and how it ran: the token totals, the
 * speeds, the cache, and the time split. The chart carries the recent turns.
 * A reading the record does not hold is left out, so a legacy branch draws no
 * zeros.
 */
export const SessionStatisticsPanel = ({
  metrics,
  modelName,
  onOpenTrace,
  turns,
  unloadedTurnCount = 0,
}: SessionStatisticsProps) => {
  const { t } = useTranslation();
  const locale = useMetricsLocale();
  const points =
    turns === undefined
      ? []
      : outputThroughputPoints(turns, { unloadedTurnCount });
  const { usage } = metrics;
  const total = totalTokensOf(usage);
  const cacheHitRate = usage === undefined ? undefined : cacheHitRateOf(usage);
  const cacheReadTokens = usage?.inputTokenDetails?.cacheReadTokens;
  const uncachedTokens = usage?.inputTokenDetails?.noCacheTokens;
  const outputTokens = usage?.outputTokens;
  const peak = peakThroughput(points);
  const latest = points.at(-1)?.outputTokensPerSecond;
  const averageTtftMs =
    metrics.ttftCount > 0 ? metrics.ttftSumMs / metrics.ttftCount : undefined;
  const speed = (rate: number) =>
    t("metrics.performance.tokensPerSecond", {
      rate: formatRate(rate, locale),
    });

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-normal text-muted-foreground text-sm">
          {t("metrics.statistics.panel")}
        </h3>
        {modelName === undefined ? null : (
          <span className="max-w-[12rem] truncate text-muted-foreground text-xs">
            {modelName}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <Row
          label={t("metrics.statistics.turnsSteps")}
          value={`${formatCount(metrics.turnCount, locale)} / ${formatCount(metrics.stepCount, locale)}`}
        />
        {total === undefined ? null : (
          <Row
            label={t("metrics.statistics.totalTokens")}
            value={formatCompactTokenCount(total)}
          />
        )}
        {metrics.stepCount > 0 &&
        metrics.outputTokensPerSecond !== undefined ? (
          <Row
            label={t("metrics.statistics.averageSpeed")}
            value={speed(metrics.outputTokensPerSecond)}
          />
        ) : null}
        {peak === undefined ? null : (
          <Row label={t("metrics.statistics.peakSpeed")} value={speed(peak)} />
        )}
        {latest === undefined ? null : (
          <Row
            label={t("metrics.statistics.latestSpeed")}
            value={speed(latest)}
          />
        )}
        {points.length < 2 ? null : (
          <div className="py-1">
            <OutputThroughputSparkline points={points} />
          </div>
        )}
        {cacheHitRate === undefined ? null : (
          <Row
            label={t("metrics.statistics.cacheHit")}
            value={formatPercent(cacheHitRate, locale)}
          />
        )}
        {uncachedTokens === undefined ? null : (
          <Row
            label={t("metrics.statistics.uncachedInput")}
            value={formatCompactTokenCount(uncachedTokens)}
          />
        )}
        {cacheReadTokens === undefined ? null : (
          <Row
            label={t("metrics.statistics.cacheRead")}
            value={formatCompactTokenCount(cacheReadTokens)}
          />
        )}
        {outputTokens === undefined ? null : (
          <Row
            label={t("metrics.statistics.output")}
            value={formatCompactTokenCount(outputTokens)}
          />
        )}
        {metrics.modelTimeMs <= 0 ? null : (
          <Row
            label={t("metrics.statistics.modelTime")}
            value={formatDuration(metrics.modelTimeMs)}
          />
        )}
        {metrics.toolTimeMs <= 0 ? null : (
          <Row
            label={t("metrics.statistics.toolTime")}
            value={formatDuration(metrics.toolWallTimeMs ?? metrics.toolTimeMs)}
          />
        )}
        {(metrics.waitTimeMs ?? 0) <= 0 ? null : (
          <Row
            label={t("metrics.statistics.waitTime")}
            value={formatDuration(metrics.waitTimeMs!)}
          />
        )}
        {averageTtftMs === undefined ? null : (
          <Row
            label={t("metrics.statistics.averageTtft")}
            value={formatDuration(averageTtftMs)}
          />
        )}
      </div>
      {onOpenTrace === undefined ? null : (
        <div className="mt-3 border-t pt-2.5">
          <Button
            className="h-7 w-full justify-center text-xs"
            onClick={onOpenTrace}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("metrics.statistics.openTrace")}
          </Button>
        </div>
      )}
    </>
  );
};

/**
 * The Composer's statistics button and its Popover.
 *
 * The trigger reads the same speed and spend as the body, so a reader never has
 * to compare two numbers. It hides until a turn settles, because before that
 * the metrics say nothing.
 */
export const SessionStatistics = ({
  metrics,
  modelName,
  onOpenTrace,
  turns,
  unloadedTurnCount,
}: SessionStatisticsProps) => {
  const { t } = useTranslation();
  const locale = useMetricsLocale();

  if (!hasPerformance(metrics)) {
    return null;
  }

  const speedLabel =
    metrics.outputTokensPerSecond === undefined
      ? undefined
      : t("metrics.performance.tokensPerSecond", {
          rate: formatRate(metrics.outputTokensPerSecond, locale),
        });
  const total = totalTokensOf(metrics.usage);
  const totalLabel =
    total === undefined ? undefined : formatCompactTokenCount(total);

  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  aria-label={t("metrics.statistics.label")}
                  className="gap-1.5 px-1.5"
                  size="sm"
                  type="button"
                  variant="ghost"
                />
              }
            />
          }
        >
          <GaugeIcon aria-hidden="true" className="text-muted-foreground" />
          <span className="hidden items-baseline gap-1 text-xs tabular-nums @min-[420px]:inline-flex">
            {speedLabel === undefined ? null : (
              <span className="font-medium">{speedLabel}</span>
            )}
            {speedLabel !== undefined && totalLabel !== undefined ? (
              <span aria-hidden="true" className="text-muted-foreground">
                ·
              </span>
            ) : null}
            {totalLabel === undefined ? null : (
              <span className="text-muted-foreground">{totalLabel}</span>
            )}
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">
          {t("metrics.statistics.label")}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        align="end"
        className="max-h-[70vh] w-[22rem] overflow-y-auto p-4 font-normal"
      >
        <PopoverTitle className="sr-only">
          {t("metrics.statistics.panel")}
        </PopoverTitle>
        <SessionStatisticsPanel
          metrics={metrics}
          modelName={modelName}
          onOpenTrace={onOpenTrace}
          turns={turns}
          unloadedTurnCount={unloadedTurnCount}
        />
      </PopoverContent>
    </Popover>
  );
};
