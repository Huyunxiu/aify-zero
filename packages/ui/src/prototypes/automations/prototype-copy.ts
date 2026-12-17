export type PrototypeCopy = {
  readonly all: string;
  readonly clearFilters: string;
  readonly created: string;
  readonly deleted: string;
  readonly edit: string;
  readonly everyHours: (hours: number) => string;
  readonly noMatches: string;
  readonly reviewTab: string;
  readonly running: string;
  readonly saved: string;
  readonly search: string;
  readonly show: string;
  readonly sortLabel: string;
  readonly sortRuns: string;
  readonly subtitle: string;
  readonly today: string;
  readonly tomorrow: string;
};

const ENGLISH: PrototypeCopy = {
  all: "All",
  clearFilters: "Clear filters",
  created: "Automation created.",
  deleted: "Automation deleted.",
  edit: "Edit",
  everyHours: (hours) => (hours === 1 ? "Every hour" : `Every ${hours} hours`),
  noMatches: "No automations match these filters.",
  reviewTab: "Awaiting review",
  running: "Running",
  saved: "Automation saved.",
  search: "Search automations",
  show: "Show",
  sortLabel: "Sort automations",
  sortRuns: "Most runs",
  subtitle: "Run Bot work on a schedule and review each run in one place.",
  today: "Today",
  tomorrow: "Tomorrow",
};

const CHINESE: PrototypeCopy = {
  all: "全部",
  clearFilters: "清除筛选",
  created: "已创建自动化任务。",
  deleted: "已删除自动化任务。",
  edit: "编辑",
  everyHours: (hours) => `每 ${hours} 小时`,
  noMatches: "没有符合条件的自动化任务。",
  reviewTab: "待审核",
  running: "运行中",
  saved: "已保存。",
  search: "搜索自动化任务",
  show: "查看",
  sortLabel: "排序自动化任务",
  sortRuns: "运行最多",
  subtitle: "按计划运行 Bot 工作，并集中查看每次运行结果。",
  today: "今天",
  tomorrow: "明天",
};

export const prototypeCopy = (language: string): PrototypeCopy =>
  language.toLowerCase().startsWith("zh") ? CHINESE : ENGLISH;
