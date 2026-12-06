import type {
  ContextBreakdown,
  ContextBreakdownCategory,
  ContextBreakdownCategoryKey,
  ContextBreakdownItem,
} from "@workspace/agent-client";
import { CONTEXT_BREAKDOWN_CATEGORY_KEYS } from "@workspace/agent-client";
import type { TFunction } from "i18next";
import { ChevronRightIcon } from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { Progress } from "../components/progress";
import { cn } from "../lib/utils";
import {
  formatCompactTokenCount,
  formatCount,
  useMetricsLocale,
} from "./metrics-breakdown";

/** One colour role per category, in the fixed order of the contract. */
const CATEGORY_FILLS: Record<ContextBreakdownCategoryKey, string> = {
  contextFiles: "bg-chart-2",
  messages: "bg-chart-5",
  skills: "bg-chart-3",
  systemPrompt: "bg-chart-1",
  tools: "bg-chart-4",
};

/** The translation names of the built-in instructions sections. */
const SECTION_LABEL_KEYS = {
  "approval:approval": "approvalPolicy",
  "core-instructions:rules": "coreRules",
  "environment:environment": "environment",
  "environment:session": "sessionMetadata",
  "jobs-tools:guidance": "backgroundJobs",
  "subagent:catalogue": "subagentCatalogue",
  "timers-tools:guidance": "timers",
  "tool-catalog": "toolCatalog",
} as const;

/**
 * The tenths of a percent each row prints.
 *
 * A row that rounds its own share can leave the column at 99.9 or 100.1
 * percent. The largest-remainder method moves the leftover tenths to the rows
 * that lost the most to rounding, so the printed column adds to 100 percent.
 * @param shares - the share of each row, in the order it shows.
 * @returns tenths of a percent, one per row, that add to one thousand.
 */
function displayShareTenths(shares: readonly number[]): number[] {
  const total = shares.reduce((sum, share) => sum + share, 0);
  if (total <= 0) {
    return shares.map(() => 0);
  }

  const exact = shares.map((share) => (share / total) * 1000);
  const tenths = exact.map((value) => Math.floor(value));
  let remaining = 1000 - tenths.reduce((sum, value) => sum + value, 0);
  const order = exact
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .toSorted(
      (left, right) => right.rest - left.rest || left.index - right.index
    );

  for (const slot of order) {
    if (remaining <= 0) {
      break;
    }
    tenths[slot.index] = (tenths[slot.index] ?? 0) + 1;
    remaining -= 1;
  }

  return tenths;
}

const formatShare = (locale: string, tenths: number): string =>
  new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
    style: "percent",
  }).format(tenths / 1000);

/**
 * The window bar: one segment per present category, or the plain track.
 *
 * Without a breakdown the bar keeps its old reading, so a legacy session and a
 * request whose bodies are gone draw the same quiet track, not an empty chart.
 * @param props.breakdown - the breakdown, or none.
 * @param props.usedPercent - the share of the window in use, from 0 to 1.
 */
export const ContextUsageBar = ({
  breakdown,
  usedPercent,
}: {
  breakdown?: ContextBreakdown | null;
  usedPercent: number;
}) => {
  if (breakdown === null || breakdown === undefined) {
    return (
      <Progress
        className="h-2 w-full"
        value={Math.min(100, Math.max(0, usedPercent * 100))}
      />
    );
  }

  // The segments fill only the occupied part of the window, so the bar still
  // answers "how full is it" and not only "what fills it".
  return (
    <div
      aria-hidden="true"
      className="h-2 w-full overflow-hidden rounded-full bg-muted"
    >
      <div
        className="flex h-full gap-px overflow-hidden"
        style={{ width: `${Math.min(1, Math.max(0, usedPercent)) * 100}%` }}
      >
        {breakdown.categories.map((category) => (
          <div
            className={cn("h-full", CATEGORY_FILLS[category.key])}
            key={category.key}
            style={{ flexBasis: 0, flexGrow: category.share }}
          />
        ))}
      </div>
    </div>
  );
};

/**
 * The name of one detail row.
 *
 * A path and a server name are data, so they show as they are. A known
 * instructions section reads as its job, and an unknown one keeps its id so a
 * new section is still named, not hidden.
 * @param item - one detail row.
 * @param t - the translator of the panel.
 * @returns the label, before the count is added.
 */
function itemLabel(item: ContextBreakdownItem, t: TFunction): string {
  if (item.kind === "instructionsSection") {
    const key =
      item.name === undefined
        ? undefined
        : SECTION_LABEL_KEYS[item.name as keyof typeof SECTION_LABEL_KEYS];

    return key === undefined
      ? (item.name ?? t("metrics.context.breakdown.kinds.instructionsSection"))
      : t(`metrics.context.breakdown.sections.${key}`);
  }
  if (
    item.kind === "contextFile" ||
    item.kind === "loadedSkill" ||
    item.kind === "mcpServer"
  ) {
    return item.name ?? t(`metrics.context.breakdown.kinds.${item.kind}`);
  }

  return t(`metrics.context.breakdown.kinds.${item.kind}`);
}

/** Whether a count adds information to the row. */
function showsCount(item: ContextBreakdownItem): boolean {
  return item.count !== undefined && item.count > 0;
}

/**
 * One category: its name, its share, and its details on demand.
 *
 * A category stays collapsed until the reader asks. Opening one does not close
 * another, so two parts of the window compare side by side.
 * @param props.category - one category of the breakdown.
 */
const CategoryRows = ({
  category,
  shareTenths,
}: {
  category: ContextBreakdownCategory;
  shareTenths: number;
}) => {
  const { t } = useTranslation();
  const locale = useMetricsLocale();
  const [open, setOpen] = React.useState(false);
  const label = t(`metrics.context.breakdown.categories.${category.key}`);

  return (
    <div className="flex flex-col">
      <button
        aria-expanded={open}
        className="flex items-center gap-1.5 rounded-sm px-1 py-0.5 text-left text-xs tabular-nums hover:bg-accent hover:text-accent-foreground"
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        <ChevronRightIcon
          className={cn(
            "size-3 shrink-0 transition-transform",
            open && "rotate-90"
          )}
        />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="shrink-0 text-muted-foreground">
          {formatCompactTokenCount(category.tokens, locale)}
        </span>
        <span className="w-9 shrink-0 text-right text-muted-foreground">
          {formatShare(locale, shareTenths)}
        </span>
      </button>
      {open && (
        <ul className="flex flex-col gap-0.5 pb-1 pl-5">
          {category.items.map((item, index) => {
            const name = itemLabel(item, t);
            const text = showsCount(item)
              ? `${name} (${formatCount(item.count ?? 0, locale)})`
              : name;

            return (
              <li
                className="flex items-center justify-between gap-2 text-xs tabular-nums"
                key={`${item.kind}-${item.name ?? ""}-${index}`}
              >
                <span
                  className={cn(
                    "min-w-0 truncate text-muted-foreground",
                    (item.kind === "contextFile" ||
                      item.kind === "loadedSkill" ||
                      item.kind === "mcpServer") &&
                      "font-mono"
                  )}
                  title={text}
                >
                  {text}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  {formatCompactTokenCount(item.tokens, locale)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

/**
 * The five categories of the Context Breakdown.
 *
 * The rows keep the fixed order of the contract, so the colour of a segment
 * and the order of the list stay the same from one session to the next.
 * @param props.breakdown - the breakdown to list.
 */
export const ContextBreakdownRows = ({
  breakdown,
}: {
  breakdown: ContextBreakdown;
}) => {
  const { t } = useTranslation();
  const categories = CONTEXT_BREAKDOWN_CATEGORY_KEYS.flatMap((key) => {
    const category = breakdown.categories.find((entry) => entry.key === key);

    return category === undefined ? [] : [category];
  });

  if (categories.length === 0) {
    return null;
  }

  const tenths = displayShareTenths(
    categories.map((category) => category.share)
  );

  return (
    <div className="flex flex-col gap-0.5">
      {categories.map((category, index) => (
        <CategoryRows
          category={category}
          key={category.key}
          shareTenths={tenths[index] ?? 0}
        />
      ))}
      <span className="px-1 text-muted-foreground text-xs">
        {t("metrics.context.breakdown.estimated")}
      </span>
    </div>
  );
};
