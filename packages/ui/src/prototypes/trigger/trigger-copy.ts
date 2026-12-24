import { useTranslation } from "react-i18next";

import type { IntervalUnit } from "./trigger-state";

export type TriggerCopy = {
  readonly trigger: string;
  readonly instructions: string;
  readonly prompt: string;
  readonly automationName: string;
  readonly automationMeta: string;
  readonly save: string;
  readonly cancel: string;
  readonly saved: string;
  readonly fixTrigger: string;
  readonly timeZone: (zone: string) => string;
  readonly kinds: Readonly<
    Record<"minute" | "hour" | "daily" | "weekly" | "monthly", string>
  >;
  readonly every: string;
  readonly everyLabel: string;
  readonly runPrefix: string;
  readonly unitWord: (unit: IntervalUnit, amount: number) => string;
  readonly kindWord: (kind: "daily" | "weekly" | "monthly") => string;
  readonly weekOn: string;
  readonly at: string;
  readonly onDay: string;
  readonly daySuffix: string;
  readonly runSuffix: (interval: boolean) => string;
  readonly weekdayShort: Readonly<Record<number, string>>;
  readonly weekdayName: Readonly<Record<number, string>>;
  readonly today: string;
  readonly tomorrow: string;
  readonly nextRun: string;
  readonly nextRuns: string;
  readonly noNextRun: string;
  readonly windowTitle: string;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly windowFrom: string;
  readonly windowUntil: string;
  readonly windowHint: string;
  readonly clear: string;
  readonly quickPicks: string;
  readonly atLabel: string;
  readonly timeLabel: string;
  readonly intervalLabel: string;
  readonly monthDayLabel: string;
  readonly weekdayGroupLabel: string;
  readonly weekRepeats: string;
  readonly monthRepeats: string;
  readonly intervalDecrease: string;
  readonly intervalIncrease: string;
  readonly errors: Readonly<{
    interval: string;
    at: string;
    weekdays: string;
    monthlyDay: string;
    window: string;
  }>;
};

const ENGLISH: TriggerCopy = {
  at: "at",
  atLabel: "At",
  automationMeta: "Owned by Aify",
  automationName: "Nightly build report",
  cancel: "Cancel",
  clear: "Clear",
  daySuffix: "",
  errors: {
    at: "Enter a time, for example 09:00.",
    interval: "Enter a whole number of at least 1.",
    monthlyDay: "Pick a day from 1 to 31.",
    weekdays: "Pick at least one day.",
    window: "The end cannot be before the start.",
  },
  every: "every",
  everyLabel: "Every",
  fixTrigger: "Fix the trigger before you save.",
  instructions: "Instructions",
  intervalDecrease: "Decrease interval",
  intervalIncrease: "Increase interval",
  intervalLabel: "Interval",
  kindWord: (kind) =>
    kind === "daily" ? "day" : kind === "weekly" ? "week" : "month",
  kinds: {
    daily: "Daily",
    hour: "Hours",
    minute: "Minutes",
    monthly: "Monthly",
    weekly: "Weekly",
  },
  monthDayLabel: "Day of month",
  monthRepeats:
    "Repeats every month. A month without the day uses its last day.",
  nextRun: "Next run",
  nextRuns: "Next runs",
  noNextRun: "No firing inside this window.",
  onDay: "on day",
  prompt:
    "Check the nightly build, summarize the failed tests with links to the logs, and post the result here.",
  quickPicks: "Quick picks",
  runPrefix: "Run",
  runSuffix: () => "",
  save: "Save",
  saved: "Automation saved.",
  timeLabel: "Time",
  timeZone: (zone) => `Time zone: ${zone} · The rule freezes it.`,
  today: "Today",
  tomorrow: "Tomorrow",
  trigger: "Trigger",
  unitWord: (unit, amount) => {
    if (unit === "minute") {
      return amount === 1 ? "minute" : "minutes";
    }

    return amount === 1 ? "hour" : "hours";
  },
  weekOn: "on",
  weekRepeats: "Repeats every week on the selected days.",
  weekdayGroupLabel: "Days of the week",
  weekdayName: {
    1: "Mon",
    2: "Tue",
    3: "Wed",
    4: "Thu",
    5: "Fri",
    6: "Sat",
    7: "Sun",
  },
  weekdayShort: {
    1: "M",
    2: "T",
    3: "W",
    4: "T",
    5: "F",
    6: "S",
    7: "S",
  },
  windowEnd: "Ends",
  windowFrom: "From",
  windowHint: "Both ends count. Leave a field empty to skip that bound.",
  windowStart: "Starts",
  windowTitle: "Limit to a date range",
  windowUntil: "until",
};

const CHINESE: TriggerCopy = {
  at: "",
  atLabel: "时间",
  automationMeta: "属于 Aify",
  automationName: "夜间构建报告",
  cancel: "取消",
  clear: "清除",
  daySuffix: "日",
  errors: {
    at: "请输入时间，例如 09:00。",
    interval: "请输入不小于 1 的整数。",
    monthlyDay: "请选择 1 到 31 之间的一天。",
    weekdays: "至少选择一个星期。",
    window: "结束时间不能早于开始时间。",
  },
  every: "每",
  everyLabel: "每",
  fixTrigger: "保存前先修正触发设置。",
  instructions: "指令",
  intervalDecrease: "减少间隔",
  intervalIncrease: "增加间隔",
  intervalLabel: "间隔",
  kindWord: (kind) =>
    kind === "daily" ? "天" : kind === "weekly" ? "周" : "月",
  kinds: {
    daily: "每天",
    hour: "小时",
    minute: "分钟",
    monthly: "每月",
    weekly: "每周",
  },
  monthDayLabel: "每月日期",
  monthRepeats: "每月重复；当月没有这一天时取当月最后一天。",
  nextRun: "下次触发",
  nextRuns: "接下来几次",
  noNextRun: "窗口内没有触发。",
  onDay: "",
  prompt: "检查夜间构建，汇总失败的用例并附上日志链接，把结果发到这里。",
  quickPicks: "快捷选择",
  runPrefix: "",
  runSuffix: (interval) => (interval ? "运行一次" : "运行"),
  save: "保存",
  saved: "自动化已保存。",
  timeLabel: "时间",
  timeZone: (zone) => `时区：${zone} · 规则会把它写死。`,
  today: "今天",
  tomorrow: "明天",
  trigger: "触发",
  unitWord: (unit) => (unit === "minute" ? "分钟" : "小时"),
  weekOn: "",
  weekRepeats: "每周在选定的几天重复。",
  weekdayGroupLabel: "星期",
  weekdayName: {
    1: "周一",
    2: "周二",
    3: "周三",
    4: "周四",
    5: "周五",
    6: "周六",
    7: "周日",
  },
  weekdayShort: {
    1: "一",
    2: "二",
    3: "三",
    4: "四",
    5: "五",
    6: "六",
    7: "日",
  },
  windowEnd: "结束",
  windowFrom: "从",
  windowHint: "两端都包含；留空表示这一端不设限。",
  windowStart: "开始",
  windowTitle: "限制日期范围",
  windowUntil: "到",
};

export const useTriggerCopy = (): TriggerCopy => {
  const { i18n } = useTranslation();

  return i18n.language.toLowerCase().startsWith("zh") ? CHINESE : ENGLISH;
};
