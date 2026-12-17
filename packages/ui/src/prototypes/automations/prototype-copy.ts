export type PrototypeCopy = {
  readonly all: string;
  readonly allAutomations: string;
  readonly approve: string;
  readonly approvedSummary: string;
  readonly backToAutomations: string;
  readonly clearFilters: string;
  readonly created: string;
  readonly deleted: string;
  readonly duration: string;
  readonly edit: string;
  readonly everyHours: (hours: number) => string;
  readonly isolatedSessionNote: string;
  readonly manual: string;
  readonly noMatches: string;
  readonly noRunsBody: string;
  readonly noRunsMatch: string;
  readonly noRunsSelected: string;
  readonly noRunsYet: string;
  readonly output: string;
  readonly recentRuns: string;
  readonly reviewTab: string;
  readonly runCountLabel: (count: number) => string;
  readonly runHistory: string;
  readonly runHistoryFor: (name: string) => string;
  readonly running: string;
  readonly runsTitle: string;
  readonly saved: string;
  readonly scheduled: string;
  readonly search: string;
  readonly sharedSession: string;
  readonly sharedSessionNote: string;
  readonly show: string;
  readonly showOlderRuns: string;
  readonly sortLabel: string;
  readonly sortRuns: string;
  readonly started: string;
  readonly stillRunning: string;
  readonly task: string;
  readonly today: string;
  readonly tomorrow: string;
  readonly trigger: string;
  readonly viewRuns: string;
  readonly whatItDid: string;
  readonly yesterday: string;
};

const ENGLISH: PrototypeCopy = {
  all: "All",
  allAutomations: "All automations",
  approve: "Approve",
  approvedSummary:
    "Approved. The release notes were published to the internal changelog.",
  backToAutomations: "Back to automations",
  clearFilters: "Clear filters",
  created: "Automation created.",
  deleted: "Automation deleted.",
  duration: "Duration",
  edit: "Edit",
  everyHours: (hours) => (hours === 1 ? "Every hour" : `Every ${hours} hours`),
  isolatedSessionNote:
    "Each run starts a new session. Later runs do not read this one.",
  manual: "Manual",
  noMatches: "No automations match these filters.",
  noRunsBody:
    "This automation has not run yet. The first run starts at its next scheduled time.",
  noRunsMatch: "No runs match these filters.",
  noRunsSelected: "Select a run to read it.",
  noRunsYet: "No runs yet",
  output: "Output",
  recentRuns: "Recent runs",
  reviewTab: "Awaiting review",
  runCountLabel: (count) => (count === 1 ? "1 run" : `${count} runs`),
  runHistory: "Run history",
  runHistoryFor: (name) => `Run history for ${name}`,
  running: "Running",
  runsTitle: "Runs",
  saved: "Automation saved.",
  scheduled: "Scheduled",
  search: "Search automations",
  sharedSession: "Shared session",
  sharedSessionNote:
    "Every run of this automation writes into one shared session.",
  show: "Show",
  showOlderRuns: "Show older runs",
  sortLabel: "Sort automations",
  sortRuns: "Most runs",
  started: "Started",
  stillRunning: "Still running. The result appears when the run finishes.",
  task: "Task",
  today: "Today",
  tomorrow: "Tomorrow",
  trigger: "Trigger",
  viewRuns: "View runs",
  whatItDid: "What it did",
  yesterday: "Yesterday",
};

const CHINESE: PrototypeCopy = {
  all: "全部",
  allAutomations: "全部自动化任务",
  approve: "批准",
  approvedSummary: "已批准。发布说明已发布到内部更新日志。",
  backToAutomations: "返回自动化任务",
  clearFilters: "清除筛选",
  created: "已创建自动化任务。",
  deleted: "已删除自动化任务。",
  duration: "耗时",
  edit: "编辑",
  everyHours: (hours) => `每 ${hours} 小时`,
  isolatedSessionNote:
    "每次运行都会开始一个新对话，之后的运行不会读到这次内容。",
  manual: "手动",
  noMatches: "没有符合条件的自动化任务。",
  noRunsBody: "这个自动化任务还没有运行过。首次运行会在下一个计划时间开始。",
  noRunsMatch: "没有符合条件的运行。",
  noRunsSelected: "选择一次运行查看详情。",
  noRunsYet: "尚无运行记录",
  output: "输出",
  recentRuns: "最近运行",
  reviewTab: "待审核",
  runCountLabel: (count) => `${count} 次运行`,
  runHistory: "运行记录",
  runHistoryFor: (name) => `${name} 的运行记录`,
  running: "运行中",
  runsTitle: "运行",
  saved: "已保存。",
  scheduled: "定时",
  search: "搜索自动化任务",
  sharedSession: "共用会话",
  sharedSessionNote: "这个自动化任务的每次运行都会写入同一个会话。",
  show: "查看",
  showOlderRuns: "显示更早的运行",
  sortLabel: "排序自动化任务",
  sortRuns: "运行最多",
  started: "开始",
  stillRunning: "仍在运行。运行结束后会显示结果。",
  task: "任务",
  today: "今天",
  tomorrow: "明天",
  trigger: "触发方式",
  viewRuns: "查看运行",
  whatItDid: "执行过程",
  yesterday: "昨天",
};

export const prototypeCopy = (language: string): PrototypeCopy =>
  language.toLowerCase().startsWith("zh") ? CHINESE : ENGLISH;
