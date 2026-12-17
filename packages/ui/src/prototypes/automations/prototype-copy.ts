export type PrototypeCopy = {
  readonly actions: string;
  readonly all: string;
  readonly automation: string;
  readonly clearFilters: string;
  readonly created: string;
  readonly deleted: string;
  readonly edit: string;
  readonly everyHours: (hours: number) => string;
  readonly lastActivity: string;
  readonly noMatches: string;
  readonly noRuns: string;
  readonly runs: string;
  readonly saved: string;
  readonly search: string;
  readonly today: string;
  readonly tomorrow: string;
};

const ENGLISH: PrototypeCopy = {
  actions: "Actions",
  all: "All",
  automation: "Automation",
  clearFilters: "Clear filters",
  created: "Automation created.",
  deleted: "Automation deleted.",
  edit: "Edit",
  everyHours: (hours) => (hours === 1 ? "Every hour" : `Every ${hours} hours`),
  lastActivity: "Last activity",
  noMatches: "No automations match these filters.",
  noRuns: "No runs yet",
  runs: "Runs",
  saved: "Automation saved.",
  search: "Search automations",
  today: "Today",
  tomorrow: "Tomorrow",
};

const CHINESE: PrototypeCopy = {
  actions: "操作",
  all: "全部",
  automation: "自动化任务",
  clearFilters: "清除筛选",
  created: "已创建自动化任务。",
  deleted: "已删除自动化任务。",
  edit: "编辑",
  everyHours: (hours) => `每 ${hours} 小时`,
  lastActivity: "最近活动",
  noMatches: "没有符合条件的自动化任务。",
  noRuns: "还没有运行",
  runs: "运行",
  saved: "已保存。",
  search: "搜索自动化任务",
  today: "今天",
  tomorrow: "明天",
};

export const prototypeCopy = (language: string): PrototypeCopy =>
  language.toLowerCase().startsWith("zh") ? CHINESE : ENGLISH;
