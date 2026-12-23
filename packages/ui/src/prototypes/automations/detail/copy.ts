import type { RecurrenceRule } from "@workspace/agent-client";
import { useTranslation } from "react-i18next";

import { prototypeCopy } from "../prototype-copy";
import { dayLabel, formatClock } from "../prototype-format";

export type DetailCopy = {
  readonly approvedToast: string;
  readonly automationFired: string;
  readonly backToAutomations: string;
  readonly backToRuns: string;
  readonly bots: string;
  readonly completed: string;
  readonly createdToast: string;
  readonly deniedToast: string;
  readonly failed: string;
  readonly hours: string;
  readonly lastRun: string;
  readonly manualRun: string;
  readonly model: string;
  readonly manualRunPassed: string;
  readonly manualRunSummary: string;
  readonly newSession: string;
  readonly nextRun: string;
  readonly noRunSelected: string;
  readonly noRunSelectedHint: string;
  readonly noRuns: string;
  readonly noRunsHint: string;
  readonly pausedToast: string;
  readonly projects: string;
  readonly replyDone: string;
  readonly replyPlaceholder: string;
  readonly replyWaiting: string;
  readonly resumedToast: string;
  readonly running: string;
  readonly runs: string;
  readonly savedToast: string;
  readonly send: string;
  readonly settings: string;
  readonly settingsNav: string;
  readonly skipped: string;
  readonly untitled: string;
  readonly waiting: string;
  readonly waitingForReview: string;
};

const ENGLISH: DetailCopy = {
  approvedToast: "Approved. The run continues.",
  automationFired: "Automation fired",
  backToAutomations: "Back to automations",
  backToRuns: "Back to run history",
  bots: "Bots",
  completed: "Completed",
  createdToast: "Automation created.",
  deniedToast: "Denied. The run was told not to continue.",
  failed: "Failed",
  hours: "hours",
  lastRun: "Last run",
  manualRun: "Manual run",
  model: "Model",
  manualRunPassed: "Manual run passed",
  manualRunSummary: "All checks passed. No regressions found.",
  newSession: "New session",
  nextRun: "Next run",
  noRunSelected: "No run selected",
  noRunSelectedHint: "Pick a run on the left to read its session.",
  noRuns: "No runs yet",
  noRunsHint: "Press Run now to start the first run.",
  pausedToast: "Automation paused.",
  projects: "Projects",
  replyDone: "Noted.",
  replyPlaceholder: "Reply to this run…",
  replyWaiting: "I will use that once the pending call is approved.",
  resumedToast: "Automation resumed.",
  running: "Running",
  runs: "Run history",
  savedToast: "Automation saved.",
  send: "Send",
  settings: "Settings",
  settingsNav: "Settings",
  skipped: "Skipped",
  untitled: "Untitled automation",
  waiting: "Waiting for review",
  waitingForReview: "Waiting for your approval",
};

const CHINESE: DetailCopy = {
  approvedToast: "已允许，运行继续。",
  automationFired: "自动化已触发",
  backToAutomations: "返回自动化",
  backToRuns: "返回运行历史",
  bots: "Bot",
  completed: "已完成",
  createdToast: "已创建自动化任务。",
  deniedToast: "已拒绝，运行不会继续该操作。",
  failed: "失败",
  hours: "小时",
  lastRun: "最近运行",
  manualRun: "手动运行",
  model: "模型",
  manualRunPassed: "手动运行通过",
  manualRunSummary: "所有检查通过，没有发现回归。",
  newSession: "新会话",
  nextRun: "下次运行",
  noRunSelected: "未选择运行",
  noRunSelectedHint: "在左侧选择一次运行，查看对应的会话。",
  noRuns: "还没有运行记录",
  noRunsHint: "点击“立即运行”开始第一次运行。",
  pausedToast: "自动化已暂停。",
  projects: "项目",
  replyDone: "收到。",
  replyPlaceholder: "回复这次运行…",
  replyWaiting: "待审批的操作通过后，我会用上这条信息。",
  resumedToast: "自动化已恢复。",
  running: "运行中",
  runs: "运行历史",
  savedToast: "已保存。",
  send: "发送",
  settings: "设置",
  settingsNav: "设置",
  skipped: "已跳过",
  untitled: "未命名自动化任务",
  waiting: "等待审核",
  waitingForReview: "等待你的审批",
};

export const detailCopy = (language: string): DetailCopy =>
  language.toLowerCase().startsWith("zh") ? CHINESE : ENGLISH;

export const useDetailCopy = (): DetailCopy => {
  const { i18n } = useTranslation();

  return detailCopy(i18n.language);
};

/** A run stamp: "Today 09:00", "Yesterday 21:00", or "Mon, Dec 15 09:00". */
export const formatRunTime = (
  value: number,
  now: number,
  language: string
): string => {
  const copy = prototypeCopy(language);

  return `${dayLabel(value, now, language, copy)} ${formatClock(
    value,
    language
  )}`;
};

export const formatDuration = (durationMs: number | null): string => {
  if (durationMs === null) {
    return "";
  }

  const seconds = Math.round(durationMs / 1000);

  if (seconds < 60) {
    return `${seconds}s`;
  }

  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

const WEEKDAY_ATOM = new Date(Date.UTC(2024, 0, 1));

/** The same day a week shows in the week picker, built from an ISO weekday. */
const weekdayName = (
  day: number,
  language: string,
  style: "long" | "short"
): string =>
  new Intl.DateTimeFormat(language, {
    timeZone: "UTC",
    weekday: style,
  }).format(WEEKDAY_ATOM.getTime() + (day - 1) * 86_400_000);

/** One schedule rule as a person reads it: "Every day at 09:00". */
export const formatSchedule = (
  rule: RecurrenceRule,
  language: string
): string => {
  const chinese = language.toLowerCase().startsWith("zh");

  if (rule.type === "interval") {
    const hours = rule.everySeconds / 3600;

    if (chinese) {
      return `每 ${hours} 小时`;
    }

    return hours === 1 ? "Every hour" : `Every ${hours} hours`;
  }

  if (rule.type === "daily") {
    return chinese ? `每天 ${rule.at}` : `Every day at ${rule.at}`;
  }

  if (chinese) {
    const days = rule.weekdays
      .map((day) => weekdayName(day, "zh-CN", "short"))
      .join("、");

    return `每${days} ${rule.at}`;
  }

  const days = rule.weekdays.map((day) => weekdayName(day, "en-US", "long"));

  return `Every ${days.join(days.length > 2 ? ", " : " and ")} at ${rule.at}`;
};
