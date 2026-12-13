import { useQuery } from "@tanstack/react-query";
import type {
  ContextBreakdown,
  ContextBreakdownCategory,
  ContextBreakdownCategoryKey,
} from "@workspace/agent-client";
import { ICON_STROKE_WIDTH } from "@workspace/ui/theme";
import { SparklesIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../components/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "../components/popover";
import { Progress } from "../components/progress";
import { contextBreakdownQueryOptions } from "../lib/context-breakdown-query";
import { client } from "../lib/orpc";
import { cn } from "../lib/utils";
import {
  ContextCategoryList,
  ContextCompositionGrid,
  presentCategories,
} from "./context-breakdown";
import { formatCompactTokenCount, useMetricsLocale } from "./metrics-breakdown";

const ICON_RADIUS = 10;
const ICON_VIEWBOX = 24;
const ICON_CENTER = 12;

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

/**
 * The category that fills most of the window.
 *
 * The panel opens on it, so the first read is the part a reader is most likely
 * to act on.
 * @param categories - the categories the breakdown holds.
 * @returns the heaviest category, or none when the list is empty.
 */
function largestCategory(
  categories: readonly ContextBreakdownCategory[]
): ContextBreakdownCategory | undefined {
  let best: ContextBreakdownCategory | undefined;

  for (const category of categories) {
    if (best === undefined || category.tokens > best.tokens) {
      best = category;
    }
  }

  return best;
}

/** The selected Model, as a quiet badge beside the title. */
const ModelBadge = ({ name }: { name: string }) => (
  <span className="flex max-w-[9rem] items-center gap-1.5 rounded-md bg-accent px-2 py-1 text-muted-foreground text-xs">
    <SparklesIcon aria-hidden="true" className="size-3.5 shrink-0" />
    <span className="truncate">{name}</span>
  </span>
);

export type ContextOccupancyPanelProps = {
  /** The footprint of the prompt the next call will read. */
  usedTokens: number;
  /** The window of the selected model. */
  maxTokens: number;
  /** Starts a compaction; absent when this view cannot compact. */
  onCompact?: () => void;
  /** Whether the Compact action may run now. */
  compactDisabled?: boolean;
  /**
   * What fills the window. `null` says the read found no breakdown; the panel
   * then draws the share it can without one.
   */
  breakdown?: ContextBreakdown | null;
  /** The selected Model's name; absent leaves the badge out. */
  modelName?: string;
};

/**
 * The body of the Composer's context Popover.
 *
 * It answers what fills the window now: the selected category, the composition
 * of the whole window, and one row per category. What the branch has spent and
 * how fast it ran live in the performance Popover instead.
 */
export const ContextOccupancyPanel = ({
  breakdown,
  compactDisabled = false,
  maxTokens,
  modelName,
  onCompact,
  usedTokens,
}: ContextOccupancyPanelProps) => {
  const { t } = useTranslation();
  const locale = useMetricsLocale();
  const { label: percentLabel, usedPercent } = useOccupancy(
    usedTokens,
    maxTokens
  );
  const used = formatCompactTokenCount(usedTokens, locale);
  const limit = formatCompactTokenCount(maxTokens, locale);
  const [selectedKey, setSelectedKey] = useState<ContextBreakdownCategoryKey>();
  const categories =
    breakdown === null || breakdown === undefined
      ? []
      : presentCategories(breakdown);
  const largest = largestCategory(categories);
  const selected =
    categories.find((category) => category.key === selectedKey) ?? largest;
  const selectedLabel =
    selected === undefined
      ? undefined
      : t(`metrics.context.breakdown.categories.${selected.key}`);
  const selectedShare =
    selected === undefined || maxTokens <= 0
      ? "0%"
      : new Intl.NumberFormat(locale, {
          maximumFractionDigits: 0,
          style: "percent",
        }).format(selected.tokens / maxTokens);
  const compact =
    onCompact === undefined ? null : (
      <Button
        className="h-6 shrink-0 px-1.5 text-xs"
        disabled={compactDisabled}
        onClick={onCompact}
        size="xs"
        type="button"
        variant="ghost"
      >
        {t("metrics.context.compact")}
      </Button>
    );

  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold text-sm">{t("metrics.context.title")}</h3>
        {modelName === undefined ? null : <ModelBadge name={modelName} />}
      </div>
      <div className="flex items-end justify-between gap-3 pt-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="font-semibold text-2xl tabular-nums tracking-tight">
            {formatCompactTokenCount(selected?.tokens ?? usedTokens, locale)}
          </span>
          {selectedLabel === undefined ? null : (
            <span className="truncate text-muted-foreground text-sm">
              {selectedLabel}
            </span>
          )}
        </div>
        <span className="shrink-0 rounded-md bg-accent px-2 py-0.5 font-medium text-foreground/80 text-xs tabular-nums">
          {percentLabel}
        </span>
      </div>
      {breakdown === null || breakdown === undefined ? (
        <Progress
          className="h-2 w-full"
          value={Math.min(100, Math.max(0, usedPercent * 100))}
        />
      ) : (
        <>
          <ContextCompositionGrid
            breakdown={breakdown}
            usedPercent={usedPercent}
          />
          <ContextCategoryList
            breakdown={breakdown}
            onSelect={setSelectedKey}
            selectedKey={selected?.key}
          />
          <span className="px-2 text-muted-foreground text-xs">
            {t("metrics.context.breakdown.estimated")}
          </span>
        </>
      )}
      <div className="border-t pt-2">
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-muted-foreground text-xs">
            {selectedLabel === undefined
              ? t("metrics.context.used", { limit, used })
              : t("metrics.context.windowShare", {
                  category: selectedLabel,
                  percent: selectedShare,
                })}
          </span>
          {compact}
        </div>
      </div>
    </section>
  );
};

export type ContextOccupancyProps = Omit<
  ContextOccupancyPanelProps,
  "breakdown"
> & {
  /** A breakdown the caller holds; absent reads it when the Popover opens. */
  breakdown?: ContextBreakdown;
  /** The session whose breakdown is read; absent before the session exists. */
  sessionId?: string;
  /** Changes when a turn settles, so the breakdown refreshes at the seam. */
  revisionKey?: string;
};

/**
 * The Composer's context gauge and its Popover.
 *
 * The trigger answers "how full is the window"; the Popover answers what fills
 * it. It opens on click, so a touch reader can use it and a pointer cannot
 * dismiss it by accident.
 */
export const ContextOccupancy = ({
  breakdown,
  revisionKey = "",
  sessionId,
  ...props
}: ContextOccupancyProps) => {
  const { t } = useTranslation();
  const { maxTokens, usedTokens } = props;
  const {
    label: percentLabel,
    tone,
    usedPercent,
  } = useOccupancy(usedTokens, maxTokens);

  if (usedTokens === 0) {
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
      <PopoverContent
        align="end"
        className="max-h-[70vh] w-[22rem] overflow-y-auto"
      >
        <PopoverTitle className="sr-only">
          {t("metrics.context.panel")}
        </PopoverTitle>
        <ContextBreakdownBody
          {...props}
          breakdown={breakdown}
          revisionKey={revisionKey}
          sessionId={sessionId}
        />
      </PopoverContent>
    </Popover>
  );
};

/**
 * The Popover body with its breakdown.
 *
 * A caller that already holds the breakdown passes it, and the body draws it
 * without a query. A caller that does not passes a session, and the body reads
 * the breakdown when the Popover opens.
 * @param props - the panel facts, the session, the breakdown, and the revision key.
 */
export const ContextBreakdownBody = ({
  breakdown,
  revisionKey,
  sessionId,
  ...panel
}: Omit<ContextOccupancyPanelProps, "breakdown"> & {
  /**
   * A breakdown the caller holds, or `undefined` to read it from the session.
   *
   * The prop is required on purpose: a caller that forgets to hand its held
   * value down would then read the session instead, and nothing on screen
   * would say so.
   */
  breakdown: ContextBreakdown | undefined;
  sessionId?: string;
  revisionKey: string;
}) => {
  if (breakdown !== undefined) {
    return <ContextOccupancyPanel {...panel} breakdown={breakdown} />;
  }

  return (
    <ContextBreakdownQueryBody
      {...panel}
      revisionKey={revisionKey}
      sessionId={sessionId}
    />
  );
};

/**
 * The Popover body for a caller with no breakdown of its own.
 * @param props - the panel facts, the session, and the revision key.
 */
const ContextBreakdownQueryBody = ({
  revisionKey,
  sessionId,
  ...panel
}: Omit<ContextOccupancyPanelProps, "breakdown"> & {
  sessionId?: string;
  revisionKey: string;
}) => {
  const { data } = useQuery(
    contextBreakdownQueryOptions({
      fetch: () =>
        client.session.getContextBreakdown({ sessionId: sessionId ?? "" }),
      revisionKey,
      sessionId,
      usedTokens: panel.usedTokens,
    })
  );

  return (
    <ContextOccupancyPanel {...panel} breakdown={data?.breakdown ?? null} />
  );
};
