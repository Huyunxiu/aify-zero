import type {
  ContextBreakdown,
  ContextBreakdownCategory,
  ContextBreakdownCategoryKey,
  ContextBreakdownItem,
} from "@workspace/agent-client";
import { CONTEXT_BREAKDOWN_CATEGORY_KEYS } from "@workspace/agent-client";
import type { TFunction } from "i18next";
import { ChevronUpIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "../lib/utils";
import {
  formatCompactTokenCount,
  formatCount,
  useMetricsLocale,
} from "./metrics-breakdown";

/** One colour role per category, in the fixed order of the contract. */
const CATEGORY_CELL_FILLS: Record<ContextBreakdownCategoryKey, string> = {
  contextFiles: "bg-chart-2/50",
  memory: "bg-chart-6/50",
  messages: "bg-chart-5/50",
  skills: "bg-chart-3/50",
  systemPrompt: "bg-chart-1/50",
  tools: "bg-chart-4/50",
};

const CATEGORY_SWATCHES: Record<ContextBreakdownCategoryKey, string> = {
  contextFiles: "bg-chart-2/70",
  memory: "bg-chart-6/70",
  messages: "bg-chart-5/70",
  skills: "bg-chart-3/70",
  systemPrompt: "bg-chart-1/70",
  tools: "bg-chart-4/70",
};

/** The kinds that name a place, so their rows read as code. */
const PATH_KINDS = new Set<ContextBreakdownItem["kind"]>([
  "contextFile",
  "loadedSkill",
  "mcpServer",
]);

/** The translation names of the built-in instructions sections. */
const SECTION_LABEL_KEYS = {
  "approval:approval": "approvalPolicy",
  "bots-tools:guidance": "botsTools",
  "core-instructions:rules": "coreRules",
  "environment:environment": "environment",
  "environment:session": "sessionMetadata",
  "jobs-tools:guidance": "backgroundJobs",
  "memory:index": "botMemory",
  "subagent:catalogue": "subagentCatalogue",
  "timers-tools:guidance": "timers",
  "tool-catalog": "toolCatalog",
} as const;

/** How many squares the composition grid draws, at 24 a row. */
const GRID_CELLS = 96;

/**
 * The categories a breakdown holds, in the fixed order of the contract.
 *
 * An empty category is left out: it would add a colour and a row that the
 * window does not use.
 * @param breakdown - the breakdown to read.
 * @returns the categories that hold tokens.
 */
export function presentCategories(
  breakdown: ContextBreakdown
): ContextBreakdownCategory[] {
  return CONTEXT_BREAKDOWN_CATEGORY_KEYS.flatMap((key) => {
    const category = breakdown.categories.find((entry) => entry.key === key);

    return category === undefined || category.tokens <= 0 ? [] : [category];
  });
}

/**
 * The composition grid: one square per share of the window.
 *
 * The filled part of the grid is the used part of the window, and each colour
 * fills it in proportion to its category. A reader compares the colours the
 * same way in every session, because the order of the categories is fixed.
 * @param props.breakdown - the breakdown to draw.
 * @param props.usedPercent - the share of the window in use, from 0 to 1.
 */
export const ContextCompositionGrid = ({
  breakdown,
  usedPercent,
}: {
  breakdown: ContextBreakdown;
  usedPercent: number;
}) => {
  const categories = presentCategories(breakdown);
  const totalShare = categories.reduce(
    (sum, category) => sum + category.share,
    0
  );
  const filled = Math.min(
    GRID_CELLS,
    Math.round(Math.min(1, Math.max(0, usedPercent)) * GRID_CELLS)
  );
  const lastFill =
    categories.length === 0
      ? undefined
      : CATEGORY_CELL_FILLS[categories.at(-1)!.key];

  const fillAt = (cell: number): string | undefined => {
    if (cell >= filled || totalShare <= 0) {
      return undefined;
    }
    const position = (cell + 0.5) / filled;
    let running = 0;
    for (const category of categories) {
      running += category.share / totalShare;
      if (position <= running) {
        return CATEGORY_CELL_FILLS[category.key];
      }
    }

    return lastFill;
  };

  return (
    <div
      aria-hidden="true"
      className="grid grid-cols-[repeat(24,minmax(0,1fr))] gap-0.5"
    >
      {Array.from({ length: GRID_CELLS }, (_, cell) => (
        <span
          className={cn(
            "aspect-square rounded-[2px]",
            fillAt(cell) ?? "bg-muted"
          )}
          key={cell}
        />
      ))}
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
export function itemLabel(item: ContextBreakdownItem, t: TFunction): string {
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

/** The last segment of a path, which is the name a reader knows the file by. */
function baseName(item: ContextBreakdownItem): string {
  if (item.kind !== "contextFile" || item.name === undefined) {
    return "";
  }

  const segments = item.name.split("/").filter((segment) => segment.length > 0);

  return segments.at(-1) ?? item.name;
}

/**
 * The categories of the window, and the details of the selected one.
 *
 * One category stays open at a time: the selected row carries the big number
 * and the footer share, so the panel answers one question at a time.
 * @param props.breakdown - the breakdown to list.
 * @param props.selectedKey - the category the panel reads now.
 * @param props.onSelect - reports a category the reader picked.
 */
export const ContextCategoryList = ({
  breakdown,
  onSelect,
  selectedKey,
}: {
  breakdown: ContextBreakdown;
  selectedKey?: ContextBreakdownCategoryKey;
  onSelect: (key: ContextBreakdownCategoryKey) => void;
}) => {
  const { t } = useTranslation();
  const locale = useMetricsLocale();
  const categories = presentCategories(breakdown);

  if (categories.length === 0) {
    return null;
  }

  return (
    <ul className="flex flex-col">
      {categories.map((category) => {
        const selected = category.key === selectedKey;
        const hasItems = category.items.length > 0;
        const label = t(`metrics.context.breakdown.categories.${category.key}`);

        return (
          <li key={category.key}>
            <button
              aria-expanded={selected && hasItems}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm tabular-nums",
                selected ? "bg-muted" : "hover:bg-accent"
              )}
              onClick={() => onSelect(category.key)}
              type="button"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "size-2.5 shrink-0 rounded-[3px]",
                  CATEGORY_SWATCHES[category.key]
                )}
              />
              <span className="flex min-w-0 flex-1 items-center gap-1">
                <span className="truncate">{label}</span>
                {selected && hasItems ? (
                  <ChevronUpIcon
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                ) : null}
              </span>
              <span
                className={cn(
                  "shrink-0",
                  selected ? "font-medium" : "text-muted-foreground"
                )}
              >
                {formatCompactTokenCount(category.tokens, locale)}
              </span>
            </button>
            {selected && hasItems ? (
              <ul className="flex flex-col pb-1">
                {category.items.map((item, index) => {
                  const name = itemLabel(item, t);
                  const text = showsCount(item)
                    ? `${name} (${formatCount(item.count ?? 0, locale)})`
                    : name;
                  const shown =
                    item.kind === "contextFile" ? baseName(item) : text;

                  return (
                    <li
                      className="flex items-center justify-between gap-2 py-1 pr-2 pl-7 text-sm tabular-nums"
                      key={`${item.kind}-${item.name ?? ""}-${index}`}
                    >
                      <span
                        className={cn(
                          "min-w-0 truncate text-muted-foreground",
                          PATH_KINDS.has(item.kind) && "font-mono"
                        )}
                        title={text}
                      >
                        {shown}
                      </span>
                      <span className="shrink-0 text-muted-foreground">
                        {formatCompactTokenCount(item.tokens, locale)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
};
