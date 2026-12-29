import type {
  ContextBreakdown,
  ContextBreakdownCategory,
  ContextBreakdownCategoryKey,
  ContextBreakdownItem,
} from "@workspace/agent-client";
import { CONTEXT_BREAKDOWN_CATEGORY_KEYS } from "@workspace/agent-client";
import { ChevronRightIcon } from "@workspace/ui/icons";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { cn } from "../../lib/utils";
import {
  formatCompactTokenCount,
  formatCount,
  useMetricsLocale,
} from "./metrics-breakdown";

/** One colour role per category, in the fixed order of the contract. */
const CATEGORY_CELL_FILLS: Record<ContextBreakdownCategoryKey, string> = {
  contextFiles: "bg-muted-foreground/70",
  memory: "bg-primary/30",
  messages: "bg-primary",
  skills: "bg-chart-4/50",
  systemPrompt: "bg-muted-foreground/40",
  tools: "bg-chart-4",
};

const CATEGORY_SWATCHES: Record<ContextBreakdownCategoryKey, string> = {
  contextFiles: "bg-muted-foreground/70",
  memory: "bg-primary/30",
  messages: "bg-primary",
  skills: "bg-chart-4/50",
  systemPrompt: "bg-muted-foreground/40",
  tools: "bg-chart-4",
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
  "plugin-view-context": "pluginViewContext",
  "subagent:catalogue": "subagentCatalogue",
  "timers-tools:guidance": "timers",
  "tool-catalog": "toolCatalog",
} as const;

/** How many squares the composition grid draws, at 24 a row. */
const GRID_CELLS = 96;

/** A row of the panel: one category or the unused part of the window. */
export type ContextRowKey = ContextBreakdownCategoryKey | "unused";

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
 * How many squares each category takes inside the filled band.
 *
 * A category that holds any tokens takes at least one square, so a part under
 * one percent still shows as part of the window. The rest of the band follows
 * each category's share.
 * @param categories - the categories that hold tokens.
 * @param filled - the squares the used part of the window takes.
 * @param totalShare - the sum of the category shares.
 * @returns one count per category, in the same order.
 */
function cellCounts(
  categories: readonly ContextBreakdownCategory[],
  filled: number,
  totalShare: number
): number[] {
  if (filled <= 0 || categories.length === 0) {
    return categories.map(() => 0);
  }
  if (filled <= categories.length) {
    const order = categories
      .map((category, index) => ({ index, share: category.share }))
      .toSorted((left, right) => right.share - left.share);
    const counts = categories.map(() => 0);
    for (let slot = 0; slot < filled; slot += 1) {
      counts[order[slot]!.index] = 1;
    }

    return counts;
  }

  const counts = categories.map(() => 1);
  let remaining = filled - categories.length;
  if (totalShare <= 0) {
    return counts;
  }
  const quotas = categories.map(
    (category) => (category.share / totalShare) * remaining
  );
  const floors = quotas.map((quota) => Math.floor(quota));
  for (const [index, floor] of floors.entries()) {
    counts[index] = (counts[index] ?? 0) + floor;
    remaining -= floor;
  }
  const order = quotas
    .map((quota, index) => ({ index, rest: quota - (floors[index] ?? 0) }))
    .toSorted((left, right) => right.rest - left.rest);
  for (let slot = 0; remaining > 0; slot += 1) {
    const target = order[slot % order.length]!.index;
    counts[target] = (counts[target] ?? 0) + 1;
    remaining -= 1;
  }

  return counts;
}

/**
 * The composition grid: one square per share of the window.
 *
 * The filled part of the grid is the used part of the window, and each colour
 * fills it in proportion to its category. Every present category keeps at
 * least one square, so a small part stays visible. A reader compares the
 * colours the same way in every session, because the order of the categories
 * is fixed.
 * @param props.breakdown - the breakdown to draw.
 * @param props.usedPercent - the share of the window in use, from 0 to 1.
 * @param props.hoveredKey - the category under the pointer, or none.
 * @param props.onHover - reports the category under the pointer, or none.
 */
export const ContextCompositionGrid = ({
  breakdown,
  hoveredKey,
  onHover,
  usedPercent,
}: {
  breakdown: ContextBreakdown;
  usedPercent: number;
  hoveredKey?: ContextRowKey;
  onHover?: (key?: ContextBreakdownCategoryKey) => void;
}) => {
  const categories = presentCategories(breakdown);
  const totalShare = categories.reduce(
    (sum, category) => sum + category.share,
    0
  );
  const usedCells = Math.round(
    Math.min(1, Math.max(0, usedPercent)) * GRID_CELLS
  );
  // Every present category keeps one square, so the band never hides a part.
  const filled =
    usedPercent > 0
      ? Math.min(GRID_CELLS, Math.max(usedCells, categories.length))
      : 0;
  const counts = cellCounts(categories, filled, totalShare);
  const cells = categories.flatMap((category, index) =>
    Array.from({ length: counts[index] ?? 0 }, () => ({
      fill: CATEGORY_CELL_FILLS[category.key],
      key: category.key,
    }))
  );

  return (
    <div
      aria-hidden="true"
      className="grid grid-cols-[repeat(24,minmax(0,1fr))] gap-0.5"
      data-slot="context-grid"
      onMouseLeave={() => onHover?.()}
    >
      {Array.from({ length: GRID_CELLS }, (_, cell) => {
        const entry = cells[cell];
        const dimmed =
          entry !== undefined &&
          hoveredKey !== undefined &&
          entry.key !== hoveredKey;

        return (
          <span
            className={cn(
              "aspect-square rounded-[2px] transition-opacity",
              entry?.fill ?? "bg-muted",
              dimmed && "opacity-40"
            )}
            key={cell}
            onMouseEnter={() => onHover?.(entry?.key)}
          />
        );
      })}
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
  if (
    item.kind === "memoryIndex" &&
    (item.name === "operator" || item.name === "bot" || item.name === "project")
  ) {
    return t(`metrics.context.breakdown.memoryScopes.${item.name}`);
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
 * The share of the model window one category holds.
 *
 * A small but present share reads `<1%`, because `0%` would say the category
 * is empty.
 * @param tokens - the category's tokens.
 * @param maxTokens - the window of the selected model.
 * @param locale - the locale the digits are written in.
 * @returns the share as a percentage.
 */
export function windowShare(
  tokens: number,
  maxTokens: number,
  locale: string
): string {
  if (maxTokens <= 0 || tokens <= 0) {
    return "0%";
  }
  const share = tokens / maxTokens;
  if (share < 0.01) {
    return "<1%";
  }

  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: 0,
    style: "percent",
  }).format(share);
}

/**
 * The categories of the window, and the details of the selected one.
 *
 * One category stays open at a time: the selected row carries the big number
 * and the footer share, so the panel answers one question at a time. A second
 * pick of the open row closes its details.
 * @param props.breakdown - the breakdown to list.
 * @param props.maxTokens - the window of the selected model.
 * @param props.open - whether the selected row shows its details.
 * @param props.selectedKey - the category the panel reads now.
 * @param props.hoveredKey - the row under the pointer, or none.
 * @param props.unusedTokens - the part of the window no category holds.
 * @param props.onHover - reports the row under the pointer, or none.
 * @param props.onSelect - reports a category the reader picked.
 */
export const ContextCategoryList = ({
  breakdown,
  hoveredKey,
  maxTokens,
  onClearPluginViewContext,
  onHover,
  onOpenMemory,
  onSelect,
  open = true,
  selectedKey,
  unusedTokens,
}: {
  breakdown: ContextBreakdown;
  maxTokens: number;
  open?: boolean;
  selectedKey?: ContextBreakdownCategoryKey;
  hoveredKey?: ContextRowKey;
  unusedTokens: number;
  onClearPluginViewContext?: () => void;
  onHover?: (key?: ContextRowKey) => void;
  onOpenMemory?: () => void;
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
        const expanded = selected && open && hasItems;
        const dimmed = hoveredKey !== undefined && hoveredKey !== category.key;
        const label = t(`metrics.context.breakdown.categories.${category.key}`);

        return (
          <li
            className={cn("transition-opacity", dimmed && "opacity-40")}
            key={category.key}
          >
            <button
              aria-expanded={expanded}
              className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm tabular-nums hover:bg-accent"
              onClick={() => onSelect(category.key)}
              onMouseEnter={() => onHover?.(category.key)}
              onMouseLeave={() => onHover?.()}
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
                  <ChevronRightIcon
                    aria-hidden="true"
                    className={cn(
                      "size-3.5 shrink-0 text-muted-foreground transition-transform",
                      open && "-rotate-90"
                    )}
                  />
                ) : null}
              </span>
              <span className="flex shrink-0 items-baseline gap-1.5">
                <span className="w-12 text-right text-muted-foreground/60">
                  {formatCompactTokenCount(category.tokens)}
                </span>
                <span
                  className={cn(
                    "w-9 text-right text-xs tabular-nums",
                    selected ? "text-foreground" : "text-muted-foreground"
                  )}
                >
                  {windowShare(category.tokens, maxTokens, locale)}
                </span>
              </span>
            </button>
            {expanded ? (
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
                      className="flex items-center justify-between gap-2 py-1 pl-7 text-sm tabular-nums"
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
                      <span className="flex shrink-0 items-baseline gap-1.5">
                        {item.kind === "instructionsSection" &&
                        item.name === "plugin-view-context" &&
                        onClearPluginViewContext !== undefined ? (
                          <button
                            className="text-muted-foreground text-xs underline-offset-4 hover:text-foreground hover:underline"
                            onClick={onClearPluginViewContext}
                            type="button"
                          >
                            {t("pluginCanvas.clearContext")}
                          </button>
                        ) : null}
                        <span className="w-12 text-right text-muted-foreground">
                          {formatCompactTokenCount(item.tokens)}
                        </span>
                        {/* The share column stays reserved, so counts line up. */}
                        <span aria-hidden="true" className="w-9" />
                      </span>
                    </li>
                  );
                })}
                {category.key === "memory" && onOpenMemory !== undefined ? (
                  <li className="py-1 pl-7">
                    <button
                      className="text-muted-foreground text-xs underline-offset-4 hover:text-foreground hover:underline"
                      onClick={onOpenMemory}
                      type="button"
                    >
                      {t("metrics.context.breakdown.openMemorySettings")}
                    </button>
                  </li>
                ) : null}
              </ul>
            ) : null}
          </li>
        );
      })}
      <li
        className={cn(
          "transition-opacity",
          hoveredKey !== undefined && hoveredKey !== "unused" && "opacity-40"
        )}
        onMouseEnter={() => onHover?.("unused")}
        onMouseLeave={() => onHover?.()}
      >
        <div className="-mx-2 flex items-center gap-2 px-2 py-1.5 text-sm tabular-nums">
          <span
            aria-hidden="true"
            className="size-2.5 shrink-0 rounded-[3px] bg-muted-foreground/30"
          />
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {t("metrics.context.breakdown.unused")}
          </span>
          <span className="flex shrink-0 items-baseline gap-1.5">
            <span className="w-12 text-right text-muted-foreground/60">
              {formatCompactTokenCount(unusedTokens)}
            </span>
            <span className="w-9 text-right text-muted-foreground text-xs tabular-nums">
              {windowShare(unusedTokens, maxTokens, locale)}
            </span>
          </span>
        </div>
      </li>
    </ul>
  );
};
