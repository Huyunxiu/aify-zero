import { totalTokensOf } from "@workspace/agent-client";
import type { LanguageModelUsage } from "ai";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { DEFAULT_LANG, isLang } from "../../i18n";
import { cn } from "../../lib/utils";
import { formatDuration } from "../transcript/tool-step";

/**
 * The locale the numbers are written in.
 *
 * The labels come from the translation files, and the digits and separators
 * come from the same locale, so a Chinese reader does not get English grouping.
 * @returns the active UI locale, or the default one.
 */
export function useMetricsLocale(): string {
  const { i18n } = useTranslation();

  return isLang(i18n.language) ? i18n.language : DEFAULT_LANG;
}

/** An exact count in the active locale. */
export function formatCount(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(
    value
  );
}

/**
 * A token count, compact in every locale: `1.2K`, `12.5K`, `1.2M`.
 *
 * The unit stays Latin in every locale, so readers compare counts without
 * converting large-number units in the head. Fractions stay to one digit,
 * which is enough to tell 1.2K from 1.8K.
 */
export function formatCompactTokenCount(tokens: number): string {
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 1,
    notation: "compact",
  }).format(tokens);
}

/** A rate with one decimal place: `12.4`. */
export function formatRate(rate: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
    minimumFractionDigits: 1,
  }).format(rate);
}

/** A share from 0 to 1, as a percentage with one decimal place: `90.9%`. */
export function formatPercent(share: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
    minimumFractionDigits: 1,
    style: "percent",
  }).format(share);
}

/** One row of a section: a label on the left and a count on the right. */
const MetricRow = ({
  detail = false,
  label,
  value,
}: {
  label: string;
  value: string;
  /** A breakdown of the row above it, so it reads as one level deeper. */
  detail?: boolean;
}) => (
  <div
    className={cn(
      "flex items-center justify-between gap-3 text-xs tabular-nums",
      detail && "pl-3"
    )}
  >
    <span className={detail ? "text-muted-foreground" : undefined}>
      {label}
    </span>
    <span>{value}</span>
  </div>
);

/** One titled block of a Popover. */
export const MetricsSection = ({
  action,
  children,
  title,
}: {
  title: string;
  children: ReactNode;
  /** A control that belongs to the section, such as Compact. */
  action?: React.ReactNode;
}) => (
  <section className="flex flex-col gap-1.5">
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-medium text-muted-foreground text-xs">{title}</h3>
      {action}
    </div>
    {children}
  </section>
);

/**
 * The token rows of one usage object.
 *
 * It splits input into what came from the prompt and what came from the cache,
 * and output into the visible text and the reasoning behind it. A row with no
 * count is left out, so a provider that reports no cache does not draw a zero.
 * @param usage - the usage to break down, or none.
 * @returns the rows, or nothing when there is no usage.
 */
export const TokenUsageRows = ({ usage }: { usage?: LanguageModelUsage }) => {
  const { t } = useTranslation();
  const locale = useMetricsLocale();

  if (usage === undefined) {
    return null;
  }

  const { inputTokens } = usage;
  const { outputTokens } = usage;
  const cacheReadTokens = usage.inputTokenDetails?.cacheReadTokens;
  const cacheWriteTokens = usage.inputTokenDetails?.cacheWriteTokens;
  const noCacheTokens = usage.inputTokenDetails?.noCacheTokens;
  const textTokens = usage.outputTokenDetails?.textTokens;
  const reasoningTokens = usage.outputTokenDetails?.reasoningTokens;
  const totalTokens = totalTokensOf(usage);

  const cacheHitRate =
    cacheReadTokens !== undefined &&
    cacheReadTokens > 0 &&
    inputTokens !== undefined &&
    inputTokens > 0
      ? new Intl.NumberFormat(locale, {
          maximumFractionDigits: 0,
          style: "percent",
        }).format(cacheReadTokens / inputTokens)
      : undefined;

  // A row with no count is left out: a real zero and an unreported field both
  // say nothing the reader came for.
  const detailRow = (
    label: string,
    tokens: number | undefined,
    suffix = ""
  ): ReactNode =>
    tokens === undefined || tokens === 0 ? null : (
      <MetricRow
        detail
        label={label}
        value={`${formatCount(tokens, locale)}${suffix}`}
      />
    );

  return (
    <div className="flex flex-col gap-1">
      {inputTokens !== undefined && inputTokens > 0 && (
        <>
          <MetricRow
            label={t("metrics.usage.input")}
            value={formatCount(inputTokens, locale)}
          />
          {detailRow(t("metrics.usage.noCache"), noCacheTokens)}
          {detailRow(
            t("metrics.usage.cacheRead"),
            cacheReadTokens,
            cacheHitRate === undefined ? "" : ` · ${cacheHitRate}`
          )}
          {detailRow(t("metrics.usage.cacheWrite"), cacheWriteTokens)}
        </>
      )}
      {outputTokens !== undefined && outputTokens > 0 && (
        <>
          <MetricRow
            label={t("metrics.usage.output")}
            value={formatCount(outputTokens, locale)}
          />
          {detailRow(t("metrics.usage.text"), textTokens)}
          {detailRow(t("metrics.usage.reasoning"), reasoningTokens)}
        </>
      )}
      {totalTokens === undefined || totalTokens === 0 ? null : (
        <MetricRow
          label={t("metrics.usage.total")}
          value={formatCount(totalTokens, locale)}
        />
      )}
    </div>
  );
};

/**
 * The time of one Assistant Turn.
 *
 * A section is drawn only from facts that exist: a turn saved before the record
 * held performance draws no zeros, and a turn that ran no tool draws no tool
 * row. The tool share and the rate carry the split between model and tools,
 * which is what tells a reader where the latency came from.
 * @param props - the totals to draw.
 */
export const PerformanceRows = ({
  activeDurationMs,
  durationMs,
  modelTimeMs,
  outputTokensPerSecond,
  timeToFirstOutputMs,
  toolTimeMs,
  toolWallTimeMs,
  waitTimeMs,
}: {
  durationMs: number;
  activeDurationMs?: number;
  waitTimeMs?: number;
  modelTimeMs: number;
  toolTimeMs: number;
  toolWallTimeMs?: number;
  timeToFirstOutputMs?: number;
  outputTokensPerSecond?: number;
}) => {
  const { t } = useTranslation();
  const locale = useMetricsLocale();
  const hasWait = waitTimeMs !== undefined && waitTimeMs > 0;
  const effectiveToolMs =
    toolWallTimeMs !== undefined && toolWallTimeMs > 0
      ? toolWallTimeMs
      : toolTimeMs;

  return (
    <div className="flex flex-col gap-1">
      <MetricRow
        label={t("metrics.performance.duration")}
        value={formatDuration(durationMs)}
      />
      {hasWait && activeDurationMs !== undefined ? (
        <MetricRow
          detail
          label={t("metrics.performance.activeDuration")}
          value={formatDuration(activeDurationMs)}
        />
      ) : null}
      {hasWait ? (
        <MetricRow
          detail
          label={t("metrics.performance.waitTime")}
          value={formatDuration(waitTimeMs)}
        />
      ) : null}
      <MetricRow
        label={t("metrics.performance.model")}
        value={formatDuration(modelTimeMs)}
      />
      {effectiveToolMs > 0 && (
        <MetricRow
          label={t("metrics.performance.tools")}
          value={formatDuration(effectiveToolMs)}
        />
      )}
      {timeToFirstOutputMs !== undefined && (
        <MetricRow
          label={t("metrics.performance.firstOutput")}
          value={formatDuration(timeToFirstOutputMs)}
        />
      )}
      {outputTokensPerSecond !== undefined && (
        <MetricRow
          label={t("metrics.performance.outputSpeed")}
          value={t("metrics.performance.tokensPerSecond", {
            rate: formatRate(outputTokensPerSecond, locale),
          })}
        />
      )}
    </div>
  );
};
