export type PrototypeCopy = {
  readonly clearFilters: string;
  readonly created: string;
  readonly deleted: string;
  readonly edit: string;
  readonly everyHours: (hours: number) => string;
  readonly gridView: string;
  readonly groupedTableView: string;
  readonly listView: string;
  readonly noMatches: string;
  readonly reviewTab: string;
  readonly running: string;
  readonly saved: string;
  readonly search: string;
  readonly show: string;
  readonly tableActions: string;
  readonly tableBot: string;
  readonly tableLastRun: string;
  readonly tableName: string;
  readonly tableProject: string;
  readonly tableRuns: string;
  readonly tableSchedule: string;
  readonly tableView: string;
  readonly today: string;
  readonly tomorrow: string;
};

const ENGLISH: PrototypeCopy = {
  clearFilters: "Clear filters",
  created: "Automation created.",
  deleted: "Automation deleted.",
  edit: "Edit",
  everyHours: (hours) => (hours === 1 ? "Every hour" : `Every ${hours} hours`),
  gridView: "Grid view",
  groupedTableView: "Grouped table view",
  listView: "List view",
  noMatches: "No automations match these filters.",
  reviewTab: "Awaiting review",
  running: "Running",
  saved: "Automation saved.",
  search: "Search automations",
  show: "Show",
  tableActions: "Actions",
  tableBot: "Bot",
  tableLastRun: "Last run",
  tableName: "Name",
  tableProject: "Project",
  tableRuns: "Runs",
  tableSchedule: "Schedule",
  tableView: "Table view",
  today: "Today",
  tomorrow: "Tomorrow",
};

const CHINESE: PrototypeCopy = {
  clearFilters: "清除筛选",
  created: "已创建自动化任务。",
  deleted: "已删除自动化任务。",
  edit: "编辑",
  everyHours: (hours) => `每 ${hours} 小时`,
  gridView: "网格视图",
  groupedTableView: "分组表格视图",
  listView: "列表视图",
  noMatches: "没有符合条件的自动化任务。",
  reviewTab: "待审核",
  running: "运行中",
  saved: "已保存。",
  search: "搜索自动化任务",
  show: "查看",
  tableActions: "操作",
  tableBot: "机器人",
  tableLastRun: "最近运行",
  tableName: "名称",
  tableProject: "项目",
  tableRuns: "运行次数",
  tableSchedule: "计划",
  tableView: "表格视图",
  today: "今天",
  tomorrow: "明天",
};

export const prototypeCopy = (language: string): PrototypeCopy =>
  language.toLowerCase().startsWith("zh") ? CHINESE : ENGLISH;
