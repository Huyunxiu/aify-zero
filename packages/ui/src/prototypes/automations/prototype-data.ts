import type {
  AutomationOutputMode,
  RecurrenceRule,
} from "@workspace/agent-client";

import { createPrototypeRuns } from "./prototype-runs";
import type { PrototypeRun } from "./prototype-runs";

export const PROTOTYPE_BOTS = ["Aify", "Review Bot", "Docs Bot"] as const;

export const PROTOTYPE_PROJECTS = [
  "Web app",
  "Design System",
  "Infrastructure",
] as const;

export const PROTOTYPE_TIME_ZONE = "Asia/Shanghai";

export type PrototypeAutomation = {
  id: string;
  name: string;
  prompt: string;
  botName: string;
  projectName: string | null;
  outputMode: AutomationOutputMode;
  recurrence: RecurrenceRule;
  enabled: boolean;
  dueAt: number;
  waitReview: number;
  unread: number;
  sessionCount: number;
  runCount: number;
  runs: PrototypeRun[];
  lastActivity: number;
  sourceSessionId: string | null;
};

export type PrototypeModel = {
  readonly automations: PrototypeAutomation[];
  readonly now: number;
  readonly runningIds: ReadonlySet<string>;
  onApproveRun: (runId: string) => void;
  onCreate: () => void;
  onDelete: (automation: PrototypeAutomation) => void;
  onEdit: (automation: PrototypeAutomation) => void;
  onRunNow: (automation: PrototypeAutomation) => void;
  onToggle: (automationId: string, enabled: boolean) => void;
};

const daily = (at: string): RecurrenceRule => ({
  type: "daily",
  at,
  timeZone: PROTOTYPE_TIME_ZONE,
});

const weekly = (weekdays: number[], at: string): RecurrenceRule => ({
  type: "weekly",
  at,
  weekdays,
  timeZone: PROTOTYPE_TIME_ZONE,
});

const interval = (everySeconds: number): RecurrenceRule => ({
  type: "interval",
  everySeconds,
});

export const nextDueFor = (rule: RecurrenceRule, now = Date.now()): number => {
  if (rule.type === "interval") {
    return now + rule.everySeconds * 1000;
  }

  const [hour = 0, minute = 0] = rule.at.split(":").map(Number);
  const next = new Date(now);
  next.setHours(hour, minute, 0, 0);

  if (rule.type === "daily") {
    if (next.getTime() <= now) {
      next.setDate(next.getDate() + 1);
    }

    return next.getTime();
  }

  const weekdays = new Set(rule.weekdays);

  for (let offset = 0; offset < 8; offset += 1) {
    const day = next.getDay() === 0 ? 7 : next.getDay();

    if (weekdays.has(day) && next.getTime() > now) {
      return next.getTime();
    }

    next.setDate(next.getDate() + 1);
    next.setHours(hour, minute, 0, 0);
  }

  return next.getTime();
};

/**
 * Keeps the list counts that the screens read in step with the run records.
 *
 * A merged Automation writes many runs into one session, so `sessionCount`
 * counts sessions and `runCount` counts runs. The screens must not call both
 * "runs".
 */
export const applyRuns = (
  automation: PrototypeAutomation,
  runs: PrototypeRun[]
): PrototypeAutomation => ({
  ...automation,
  runs,
  runCount: runs.length,
  sessionCount: new Set(runs.map((run) => run.sessionId)).size,
  waitReview: runs.filter((run) => run.status === "wait_review").length,
  lastActivity: runs[0]?.startedAt ?? automation.lastActivity,
});

export const orderAutomations = (
  automations: readonly PrototypeAutomation[]
): PrototypeAutomation[] =>
  [...automations].toSorted(
    (left, right) =>
      Number(right.enabled) - Number(left.enabled) || left.dueAt - right.dueAt
  );

export const createPrototypeAutomations = (
  now = Date.now()
): PrototypeAutomation[] => {
  const hoursAgo = (hours: number): number => now - hours * 3_600_000;
  const nightly = daily("22:00");
  const dependency = daily("14:00");
  const release = weekly([4], "16:00");
  const planning = weekly([5], "08:30");
  const docs = interval(21_600);
  const followUp = weekly([1], "09:00");

  const base: Omit<PrototypeAutomation, "runs" | "runCount">[] = [
    {
      id: "nightly-build-check",
      name: "Nightly build check",
      prompt:
        "Check that the nightly build passed. Report the failing job and the first broken test.",
      botName: "Review Bot",
      projectName: "Web app",
      outputMode: "merged",
      recurrence: nightly,
      enabled: true,
      dueAt: nextDueFor(nightly, now),
      waitReview: 1,
      unread: 2,
      sessionCount: 24,
      lastActivity: hoursAgo(9),
      sourceSessionId: "session-nightly-build",
    },
    {
      id: "dependency-audit",
      name: "Dependency audit",
      prompt:
        "Look for dependency updates with security advisories. Open one issue per affected package.",
      botName: "Aify",
      projectName: "Infrastructure",
      outputMode: "isolated",
      recurrence: dependency,
      enabled: true,
      dueAt: nextDueFor(dependency, now),
      waitReview: 0,
      unread: 0,
      sessionCount: 8,
      lastActivity: hoursAgo(22),
      sourceSessionId: null,
    },
    {
      id: "release-notes-draft",
      name: "Release notes draft",
      prompt:
        "Draft release notes from the merged pull requests since the last tag. Keep each item to one line.",
      botName: "Docs Bot",
      projectName: "Web app",
      outputMode: "merged",
      recurrence: release,
      enabled: true,
      dueAt: nextDueFor(release, now),
      waitReview: 1,
      unread: 1,
      sessionCount: 12,
      lastActivity: hoursAgo(30),
      sourceSessionId: "session-release-notes",
    },
    {
      id: "weekly-planning-digest",
      name: "Weekly planning digest",
      prompt:
        "Summarize open reviews, blocked issues, and the decisions the team needs this week.",
      botName: "Aify",
      projectName: "Design System",
      outputMode: "isolated",
      recurrence: planning,
      enabled: true,
      dueAt: nextDueFor(planning, now),
      waitReview: 0,
      unread: 1,
      sessionCount: 5,
      lastActivity: hoursAgo(52),
      sourceSessionId: null,
    },
    {
      id: "docs-link-check",
      name: "Docs link check",
      prompt:
        "Crawl the documentation site and list broken internal links. Group findings by page.",
      botName: "Docs Bot",
      projectName: null,
      outputMode: "isolated",
      recurrence: docs,
      enabled: true,
      dueAt: nextDueFor(docs, now),
      waitReview: 0,
      unread: 3,
      sessionCount: 31,
      lastActivity: hoursAgo(4),
      sourceSessionId: "session-docs-links",
    },
    {
      id: "customer-follow-up",
      name: "Customer follow-up",
      prompt:
        "Draft a follow-up for each open customer conversation that has waited more than two days.",
      botName: "Aify",
      projectName: "Design System",
      outputMode: "merged",
      recurrence: followUp,
      enabled: false,
      dueAt: nextDueFor(followUp, now),
      waitReview: 0,
      unread: 0,
      sessionCount: 4,
      lastActivity: hoursAgo(74),
      sourceSessionId: "session-customer-follow-up",
    },
    {
      id: "security-digest",
      name: "Security digest",
      prompt:
        "Review new security advisories for the workspace dependencies and list the ones that need action.",
      botName: "Review Bot",
      projectName: "Infrastructure",
      outputMode: "isolated",
      recurrence: weekly([1], "07:30"),
      enabled: true,
      dueAt: nextDueFor(weekly([1], "07:30"), now),
      waitReview: 0,
      unread: 0,
      sessionCount: 0,
      lastActivity: now,
      sourceSessionId: null,
    },
  ];

  return base.map((automation) => {
    const withRuns: PrototypeAutomation = {
      ...automation,
      runCount: 0,
      runs: [],
    };

    return applyRuns(withRuns, createPrototypeRuns(withRuns, now));
  });
};
