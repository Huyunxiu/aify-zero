import { useTranslation } from "react-i18next";

import type { SortField } from "./sort-filter-state";

export type SortFilterCopy = {
  readonly filters: string;
  readonly sort: string;
  readonly sortBy: string;
  readonly sortOrder: string;
  readonly filterAndSort: string;
  readonly paletteTitle: string;
  readonly paletteDescription: string;
  readonly paletteSearch: string;
  readonly paletteEmpty: string;
  readonly selected: string;
  readonly done: string;
  readonly groupStatus: string;
  readonly groupReview: string;
  readonly groupBot: string;
  readonly groupProject: string;
  readonly needsReview: string;
  readonly statusLabels: Record<"enabled" | "paused" | "ended", string>;
  readonly sortLabels: Record<SortField, string>;
  readonly ascending: string;
  readonly descending: string;
  readonly lastRun: string;
  readonly running: string;
  readonly filterButtonLabel: (count: number) => string;
  readonly sortButtonLabel: (field: string, direction: string) => string;
  readonly sortDirectionLabel: (direction: string) => string;
  readonly sortedBy: (field: string, direction: string) => string;
  readonly resultCount: (shown: number, total: number) => string;
  readonly removeFilter: (label: string) => string;
  readonly statusChip: (label: string) => string;
  readonly botChip: (name: string) => string;
  readonly projectChip: (name: string) => string;
  readonly tableCaption: (field: string, direction: string) => string;
};

export function useSortFilterCopy(): SortFilterCopy {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.toLowerCase().startsWith("zh");
  const ascending = zh ? "升序" : "Ascending";
  const descending = zh ? "降序" : "Descending";
  const sortLabels: Record<SortField, string> = {
    name: zh ? "名称" : "Name",
    nextRun: zh ? "下次运行" : "Next run",
    lastRun: zh ? "最近运行" : "Last run",
    runs: zh ? "运行次数" : "Runs",
  };

  return {
    filters: zh ? "筛选" : "Filters",
    sort: zh ? "排序" : "Sort",
    sortBy: zh ? "排序依据" : "Sort by",
    sortOrder: zh ? "顺序" : "Order",
    filterAndSort: zh ? "筛选与排序" : "Filter & sort",
    paletteTitle: zh ? "筛选与排序自动化任务" : "Filter and sort automations",
    paletteDescription: zh
      ? "选择筛选条件、排序字段和顺序，更改立即生效。"
      : "Choose filters, a sort field, and an order. Changes apply at once.",
    paletteSearch: zh
      ? "搜索筛选项和排序方式…"
      : "Search filter and sort options…",
    paletteEmpty: zh
      ? "没有匹配的筛选项或排序方式。"
      : "No filter or sort option matches.",
    selected: zh ? "已选择" : "Selected",
    done: zh ? "完成" : "Done",
    groupStatus: zh ? "状态" : "Status",
    groupReview: zh ? "审核" : "Review",
    groupBot: "Bot",
    groupProject: zh ? "项目" : "Project",
    needsReview: zh ? "待审核" : "Needs review",
    statusLabels: {
      enabled: t("automations.enabled"),
      paused: t("automations.paused"),
      ended: t("automations.ended"),
    },
    sortLabels,
    ascending,
    descending,
    lastRun: zh ? "最近运行" : "Last run",
    running: zh ? "运行中" : "Running",
    filterButtonLabel: (count) => {
      if (count === 0) {
        return zh ? "筛选" : "Filters";
      }

      return zh ? `筛选，已应用 ${count} 项` : `Filters, ${count} active`;
    },
    sortButtonLabel: (field, direction) =>
      zh ? `按${field}${direction}排序` : `Sort by ${field}, ${direction}`,
    sortDirectionLabel: (direction) =>
      zh ? `排序方向：${direction}` : `Sort direction: ${direction}`,
    sortedBy: (field, direction) =>
      zh ? `按${field}${direction}排序` : `Sorted by ${field}, ${direction}`,
    resultCount: (shown, total) => {
      if (shown === total) {
        return zh ? `${total} 项自动化任务` : `${total} automations`;
      }

      return zh
        ? `显示 ${shown} / ${total} 项自动化任务`
        : `${shown} of ${total} automations`;
    },
    removeFilter: (label) => (zh ? `移除 ${label}` : `Remove ${label}`),
    statusChip: (label) => (zh ? `状态：${label}` : `Status: ${label}`),
    botChip: (name) => (zh ? `Bot：${name}` : `Bot: ${name}`),
    projectChip: (name) => (zh ? `项目：${name}` : `Project: ${name}`),
    tableCaption: (field, direction) =>
      zh
        ? `自动化任务列表，按${field}${direction}排序。`
        : `Automations sorted by ${field}, ${direction}.`,
  };
}
