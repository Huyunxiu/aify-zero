import type { BranchMetrics } from "@workspace/agent-client";
import { useTranslation } from "react-i18next";

import { Button } from "../components/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "../components/popover";
import { Progress } from "../components/progress";
import { cn } from "../lib/utils";
import {
  formatCompactTokenCount,
  MetricsSection,
  PerformanceRows,
  TokenUsageRows,
  useMetricsLocale,
} from "./metrics-breakdown";

const ICON_RADIUS = 10;
const ICON_VIEWBOX = 24;
const ICON_CENTER = 12;
const ICON_STROKE_WIDTH = 2;

/**
 * How full the window is, as a colour role.
 *
 * The ring stays quiet while there is room, warns while the next few turns
 * still fit, and turns destructive when a compaction is due.
 * @param usedPercent - the share of the window in use, from 0 to 1.
 * @returns the palette role for the count and the bar.
 */
function occupancyTone(
  usedPercent: number
): "muted" | "warning" | "destructive" {
  if (usedPercent >= 0.95) {
    return "destructive";
  }
  if (usedPercent >= 0.8) {
    return "warning";
  }

  return "muted";
}

/**
 * The occupancy of one window, as a share, a colour role, and a label.
 *
 * The trigger and the Popover must agree on the number and the role, so they
 * read them from one place.
 * @param usedTokens - the footprint of the next prompt.
 * @param maxTokens - the window of the selected model.
 * @returns the share from 0 to 1, its role, and the localized percentage.
 */
function useOccupancy(usedTokens: number, maxTokens: number) {
  const locale = useMetricsLocale();
  const usedPercent = maxTokens > 0 ? usedTokens / maxTokens : 0;

  return {
    label: new Intl.NumberFormat(locale, {
      maximumFractionDigits: 1,
      style: "percent",
    }).format(usedPercent),
    tone: occupancyTone(usedPercent),
    usedPercent,
  };
}

const TONE_TEXT = {
  destructive: "text-destructive",
  warning: "text-warning",
  muted: "text-muted-foreground",
} as const;

/** The ring: a quiet gauge that reads the same on every surface. */
const ContextIcon = ({ usedPercent }: { usedPercent: number }) => {
  const circumference = 2 * Math.PI * ICON_RADIUS;
  const dashOffset =
    circumference * (1 - Math.min(1, Math.max(0, usedPercent)));

  return (
    <svg
      aria-hidden="true"
      height="20"
      viewBox={`0 0 ${ICON_VIEWBOX} ${ICON_VIEWBOX}`}
      width="20"
    >
      <circle
        cx={ICON_CENTER}
        cy={ICON_CENTER}
        fill="none"
        opacity="0.25"
        r={ICON_RADIUS}
        stroke="currentColor"
        strokeWidth={ICON_STROKE_WIDTH}
      />
      <circle
        cx={ICON_CENTER}
        cy={ICON_CENTER}
        fill="none"
        opacity="0.7"
        r={ICON_RADIUS}
        stroke="currentColor"
        strokeDasharray={`${circumference} ${circumference}`}
        strokeDashoffset={dashOffset}
        strokeLinecap="round"
        strokeWidth={ICON_STROKE_WIDTH}
        style={{ transform: "rotate(-90deg)", transformOrigin: "center" }}
      />
    </svg>
  );
};

export type ContextUsagePanelProps = {
  /** The footprint of the prompt the next call will read. */
  usedTokens: number;
  /** The window of the selected model. */
  maxTokens: number;
  /** The cumulative facts of the branch, inherited turns included. */
  metrics: BranchMetrics;
  /** Starts a compaction; absent when this view cannot compact. */
  onCompact?: () => void;
  /** Whether the Compact action may run now. */
  compactDisabled?: boolean;
};

/**
 * The body of the Composer's context Popover.
 *
 * It answers three questions in the order a reader asks them: what fills the
 * window now, what the whole branch has spent, and how fast it ran. The last
 * section is left out when no turn reported time, so a legacy record draws no
 * zeros.
 */
export const ContextUsagePanel = ({
  compactDisabled = false,
  metrics,
  maxTokens,
  onCompact,
  usedTokens,
}: ContextUsagePanelProps) => {
  const { t } = useTranslation();
  const locale = useMetricsLocale();
  const {
    label: percentLabel,
    tone,
    usedPercent,
  } = useOccupancy(usedTokens, maxTokens);
  const used = formatCompactTokenCount(usedTokens, locale);
  const limit = formatCompactTokenCount(maxTokens, locale);
  const hasPerformance = metrics.stepCount > 0;
  const averageTtftMs =
    metrics.ttftCount > 0 ? metrics.ttftSumMs / metrics.ttftCount : undefined;

  return (
    <>
      <MetricsSection
        action={
          onCompact === undefined ? undefined : (
            <Button
              className="h-6 px-1.5 text-xs"
              disabled={compactDisabled}
              onClick={onCompact}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("metrics.context.compact")}
            </Button>
          )
        }
        title={t("metrics.context.title")}
      >
        <div className="flex items-center justify-between gap-3 text-xs tabular-nums">
          <span className={cn("font-medium", TONE_TEXT[tone])}>
            {percentLabel}
          </span>
          <span className="text-muted-foreground">
            {t("metrics.context.used", { limit, used })}
          </span>
        </div>
        <Progress
          className="h-2 w-full"
          value={Math.min(100, Math.max(0, usedPercent * 100))}
        />
      </MetricsSection>
      <div className="border-t" />
      <MetricsSection title={t("metrics.session.usage")}>
        <TokenUsageRows usage={metrics.usage} />
      </MetricsSection>
      {hasPerformance && (
        <>
          <div className="border-t" />
          <MetricsSection title={t("metrics.session.performance")}>
            <PerformanceRows
              average
              durationMs={metrics.durationMs}
              modelTimeMs={metrics.modelTimeMs}
              outputTokensPerSecond={metrics.outputTokensPerSecond}
              timeToFirstOutputMs={averageTtftMs}
              toolTimeMs={metrics.toolTimeMs}
            />
          </MetricsSection>
        </>
      )}
    </>
  );
};

export type ContextUsageProps = ContextUsagePanelProps;

/**
 * The Composer's context gauge and its Popover.
 *
 * The trigger answers "how full is the window"; the Popover answers the three
 * questions behind it. It opens on click, so a touch reader can use it and a
 * pointer cannot dismiss it by accident.
 */
export const ContextUsage = (props: ContextUsageProps) => {
  const { t } = useTranslation();
  const { metrics, maxTokens, usedTokens } = props;
  const {
    label: percentLabel,
    tone,
    usedPercent,
  } = useOccupancy(usedTokens, maxTokens);

  // An empty session has nothing to report, and a `0%` badge is noise.
  if (usedTokens === 0 && metrics.turnCount === 0) {
    return null;
  }

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("metrics.context.label")}
            className={cn("gap-1.5 px-1.5", TONE_TEXT[tone])}
            size="sm"
            type="button"
            variant="ghost"
          />
        }
      >
        <span className="font-medium text-xs tabular-nums">{percentLabel}</span>
        <ContextIcon usedPercent={usedPercent} />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <PopoverTitle className="sr-only">
          {t("metrics.context.title")}
        </PopoverTitle>
        <ContextUsagePanel {...props} />
      </PopoverContent>
    </Popover>
  );
};
