import type {
  AgentToolSet,
  AgentTurn,
  BranchMetrics,
} from "@workspace/agent-client";
import { totalTokensOf } from "@workspace/agent-client";
import { GaugeIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "../components/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "../components/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { outputThroughputPoints } from "../lib/output-throughput";
import {
  formatCompactTokenCount,
  formatRate,
  PerformanceRows,
  TokenUsageRows,
  useMetricsLocale,
} from "./metrics-breakdown";
import { OutputThroughputSparkline } from "./output-throughput";

export type SessionPerformanceProps = {
  /** The cumulative facts of the branch, inherited turns included. */
  metrics: BranchMetrics;
  /** The selected Model's name; absent leaves it out of the header. */
  modelName?: string;
  /** The loaded branch, for the recent output speeds. */
  turns?: readonly AgentTurn<AgentToolSet>[];
  /** The settled Assistant Turns older than the loaded page. */
  unloadedTurnCount?: number;
};

/** Whether a settled turn reported time, which every performance read needs. */
const hasPerformance = (metrics: BranchMetrics): boolean =>
  metrics.stepCount > 0;

/**
 * The body of the Composer's performance Popover.
 *
 * It answers what the branch has spent and how fast it ran. The speed section is
 * left out when no turn reported time, so a legacy record draws no zeros.
 */
export const SessionPerformancePanel = ({
  metrics,
  modelName,
  turns,
  unloadedTurnCount = 0,
}: SessionPerformanceProps) => {
  const { t } = useTranslation();
  const locale = useMetricsLocale();
  const averageTtftMs =
    metrics.ttftCount > 0 ? metrics.ttftSumMs / metrics.ttftCount : undefined;
  const throughputPoints =
    turns === undefined
      ? []
      : outputThroughputPoints(turns, { unloadedTurnCount });
  const total = totalTokensOf(metrics.usage);
  const speedLabel =
    hasPerformance(metrics) && metrics.outputTokensPerSecond !== undefined
      ? t("metrics.performance.tokensPerSecond", {
          rate: formatRate(metrics.outputTokensPerSecond, locale),
        })
      : undefined;
  const hero =
    speedLabel ??
    (total === undefined ? undefined : formatCompactTokenCount(total));
  const heroLabel =
    speedLabel === undefined
      ? t("metrics.usage.total")
      : t("metrics.performance.outputSpeed");
  const badge =
    speedLabel === undefined || total === undefined
      ? undefined
      : formatCompactTokenCount(total);

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-normal text-muted-foreground text-sm">
          {t("metrics.performance.panel")}
        </h3>
        {modelName === undefined ? null : (
          <span className="max-w-[12rem] truncate text-muted-foreground text-xs">
            {modelName}
          </span>
        )}
      </div>
      {hero === undefined ? null : (
        <div className="flex items-end justify-between gap-3 pt-1">
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="text-2xl tabular-nums tracking-tight">{hero}</span>
            <span className="truncate text-muted-foreground text-sm">
              {heroLabel}
            </span>
          </div>
          {badge === undefined ? null : (
            <span className="shrink-0 rounded-md bg-accent px-2 py-0.5 text-foreground/80 text-xs tabular-nums">
              {badge}
            </span>
          )}
        </div>
      )}
      <div className="border-t pt-2">
        <h4 className="mb-1 text-muted-foreground text-xs">
          {t("metrics.session.usage")}
        </h4>
        <TokenUsageRows usage={metrics.usage} />
      </div>
      {hasPerformance(metrics) && (
        <div className="border-t pt-2">
          <h4 className="mb-1 text-muted-foreground text-xs">
            {t("metrics.session.performance")}
          </h4>
          <PerformanceRows
            average
            durationMs={metrics.durationMs}
            modelTimeMs={metrics.modelTimeMs}
            outputTokensPerSecond={metrics.outputTokensPerSecond}
            timeToFirstOutputMs={averageTtftMs}
            toolTimeMs={metrics.toolTimeMs}
          />
          <div className="mt-2">
            <OutputThroughputSparkline points={throughputPoints} />
          </div>
        </div>
      )}
    </>
  );
};

/**
 * The Composer's performance button and its Popover.
 *
 * The trigger reads the same speed and spend as the body, so a reader never has
 * to compare two numbers. It hides until a turn settles, because before that the
 * metrics say nothing.
 */
export const SessionPerformance = ({
  metrics,
  modelName,
  turns,
  unloadedTurnCount,
}: SessionPerformanceProps) => {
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
                  aria-label={t("metrics.performance.label")}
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
          {t("metrics.performance.label")}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        align="end"
        className="max-h-[70vh] w-[22rem] overflow-y-auto p-4 font-normal"
      >
        <PopoverTitle className="sr-only">
          {t("metrics.performance.panel")}
        </PopoverTitle>
        <SessionPerformancePanel
          metrics={metrics}
          modelName={modelName}
          turns={turns}
          unloadedTurnCount={unloadedTurnCount}
        />
      </PopoverContent>
    </Popover>
  );
};
