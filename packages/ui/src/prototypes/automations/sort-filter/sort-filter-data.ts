import type { RecurrenceRule } from "@workspace/agent-client";

import {
  createPrototypeAutomations,
  nextDueFor,
  PROTOTYPE_BOTS,
  PROTOTYPE_PROJECTS,
  PROTOTYPE_TIME_ZONE,
} from "../prototype-data";
import type { PrototypeAutomation } from "../prototype-data";

export type SortFilterModel = {
  readonly automations: readonly SortFilterAutomation[];
  readonly now: number;
  readonly runningIds: ReadonlySet<string>;
  onCreate: () => void;
  onDelete: (automation: SortFilterAutomation) => void;
  onEdit: (automation: SortFilterAutomation) => void;
  onRunNow: (automation: SortFilterAutomation) => void;
  onToggle: (automationId: string, enabled: boolean) => void;
};

export const NO_PROJECT_FILTER = "__no_project__";

export type SortFilterAutomation = PrototypeAutomation & {
  endsAt: number | null;
};

export type AutomationStatus = "enabled" | "paused" | "ended";

export type FacetOption<Value extends string = string> = {
  readonly value: Value;
  readonly count: number;
};

export type AutomationFacets = {
  readonly statuses: readonly FacetOption<AutomationStatus>[];
  readonly bots: readonly FacetOption[];
  readonly projects: readonly FacetOption[];
  readonly reviewCount: number;
};

export function automationStatus(
  automation: Pick<SortFilterAutomation, "enabled" | "endsAt">,
  now: number
): AutomationStatus {
  if (automation.enabled) {
    return "enabled";
  }

  return automation.endsAt !== null && automation.endsAt < now
    ? "ended"
    : "paused";
}

export function createSortFilterAutomations(
  now = Date.now()
): SortFilterAutomation[] {
  const base = createPrototypeAutomations(now).map((automation) => ({
    ...automation,
    endsAt:
      automation.id === "customer-follow-up" ? now - 3 * 86_400_000 : null,
  }));
  const weeklyCost: RecurrenceRule = {
    type: "weekly",
    at: "07:30",
    weekdays: [1],
    timeZone: PROTOTYPE_TIME_ZONE,
  };
  const changelog: RecurrenceRule = {
    type: "daily",
    at: "18:00",
    timeZone: PROTOTYPE_TIME_ZONE,
  };

  return [
    ...base,
    {
      id: "weekly-cost-report",
      name: "Weekly cost report",
      prompt:
        "Summarize this week's model and tool spending. Call out any team above its budget.",
      botName: "Aify",
      projectName: "Infrastructure",
      outputMode: "isolated",
      recurrence: weeklyCost,
      enabled: true,
      dueAt: nextDueFor(weeklyCost, now),
      waitReview: 0,
      unread: 0,
      sessionCount: 18,
      lastActivity: now - 7 * 3_600_000,
      sourceSessionId: null,
      endsAt: null,
    },
    {
      id: "changelog-proofread",
      name: "Changelog proofread",
      prompt:
        "Read the draft changelog against the merged pull requests. Fix unclear entries.",
      botName: "Docs Bot",
      projectName: "Web app",
      outputMode: "merged",
      recurrence: changelog,
      enabled: false,
      dueAt: nextDueFor(changelog, now),
      waitReview: 0,
      unread: 1,
      sessionCount: 5,
      lastActivity: now - 30 * 3_600_000,
      sourceSessionId: null,
      endsAt: null,
    },
  ];
}

export function createAutomationFacets(
  automations: readonly SortFilterAutomation[],
  now: number
): AutomationFacets {
  return {
    statuses: (
      [
        "enabled",
        "paused",
        "ended",
      ] as const satisfies readonly AutomationStatus[]
    ).map((value) => ({
      value,
      count: automations.filter(
        (automation) => automationStatus(automation, now) === value
      ).length,
    })),
    bots: PROTOTYPE_BOTS.map((value) => ({
      value,
      count: automations.filter((automation) => automation.botName === value)
        .length,
    })),
    projects: [
      ...PROTOTYPE_PROJECTS.map((value) => ({
        value,
        count: automations.filter(
          (automation) => automation.projectName === value
        ).length,
      })),
      {
        value: NO_PROJECT_FILTER,
        count: automations.filter(
          (automation) => automation.projectName === null
        ).length,
      },
    ],
    reviewCount: automations.filter((automation) => automation.waitReview > 0)
      .length,
  };
}
