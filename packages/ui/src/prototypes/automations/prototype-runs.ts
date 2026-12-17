import type { RecurrenceRule, SessionStatus } from "@workspace/agent-client";

import type { PrototypeAutomation } from "./prototype-data";

const MINUTE = 60_000;
const DAY = 86_400_000;
const HISTORY_DAYS = 30;

export type PrototypeRunStepState =
  | "done"
  | "error"
  | "running"
  | "wait_review";

export type PrototypeRunStep = {
  readonly label: string;
  readonly detail?: string;
  readonly state: PrototypeRunStepState;
};

export type PrototypeRun = {
  readonly id: string;
  readonly automationId: string;
  readonly sessionId: string;
  readonly merged: boolean;
  readonly status: SessionStatus;
  readonly startedAt: number;
  readonly durationMs: number | null;
  readonly trigger: "scheduled" | "manual";
  readonly summary: string;
  readonly steps: readonly PrototypeRunStep[];
  readonly output?: {
    readonly label: string;
    readonly text: string;
  };
  readonly approval?: {
    readonly title: string;
    readonly body: string;
  };
};

const localTime = (date: Date, rule: { at: string }): number => {
  const [hour = 0, minute = 0] = rule.at.split(":").map(Number);
  const copy = new Date(date);
  copy.setHours(hour, minute, 0, 0);
  return copy.getTime();
};

const occurrencesFor = (rule: RecurrenceRule, now: number): number[] => {
  const oldest = now - HISTORY_DAYS * DAY;
  const times: number[] = [];

  if (rule.type === "interval") {
    const step = rule.everySeconds * 1000;
    // A manual `Run now` can be the newest run. Start past it, so a
    // scheduled run never hides a running manual run.
    let cursor = now - 2 * 60 * MINUTE;
    while (cursor > oldest) {
      times.push(cursor);
      cursor -= step;
    }

    return times.toSorted((left, right) => left - right);
  }

  for (let offset = HISTORY_DAYS; offset >= 0; offset -= 1) {
    const day = new Date(now - offset * DAY);
    const stamp = localTime(day, rule);

    if (stamp < oldest || stamp > now) {
      continue;
    }

    if (rule.type === "daily") {
      times.push(stamp);
      continue;
    }

    const weekday = day.getDay() === 0 ? 7 : day.getDay();

    if (rule.weekdays.includes(weekday)) {
      times.push(stamp);
    }
  }

  return times;
};

const statusFor = (
  automationId: string,
  index: number,
  count: number,
  startedAt: number,
  now: number
): SessionStatus => {
  const latest = index === count - 1;
  const age = now - startedAt;

  if (automationId === "nightly-build-check") {
    return latest ? "error" : "done";
  }

  if (automationId === "dependency-audit") {
    return index > 0 && index % 14 === 0 && age > 5 * DAY ? "error" : "done";
  }

  if (automationId === "weekly-planning-digest") {
    return index === 1 && age > 7 * DAY ? "error" : "done";
  }

  if (automationId === "docs-link-check") {
    return index % 37 === 0 && age > 2 * DAY ? "error" : "done";
  }

  return "done";
};

const summaryFor = (
  automationId: string,
  status: SessionStatus,
  index: number
): string => {
  const build = 4800 + index;

  if (status === "running") {
    return automationId === "docs-link-check"
      ? "Checking 248 documentation pages for broken links…"
      : "Running the task…";
  }

  switch (automationId) {
    case "nightly-build-check": {
      return status === "error"
        ? "Build #4821 failed in test-integration: 3 tests failed in apps/web/checkout."
        : `Build #${build} passed. 214 tests passed, no new warnings.`;
    }
    case "dependency-audit": {
      return status === "error"
        ? "Registry request timed out after 30 s. No issues were drafted."
        : "Found 2 advisories. Drafted one issue each for undici and vite.";
    }
    case "release-notes-draft": {
      return status === "wait_review"
        ? "Drafted 12 release notes from 8 merged pull requests."
        : "Drafted 9 release notes from 6 merged pull requests.";
    }
    case "weekly-planning-digest": {
      return status === "error"
        ? "Could not read the board: the connection closed after 20 s."
        : "4 open reviews, 2 blocked issues, 3 decisions needed this week.";
    }
    case "docs-link-check": {
      return status === "error"
        ? "Could not reach docs.example.com (503). Checked 0 pages."
        : "Checked 248 pages. 5 broken internal links found, grouped by page.";
    }
    case "customer-follow-up": {
      return "Drafted 3 follow-ups. No messages were sent.";
    }
    case "security-digest": {
      return status === "error"
        ? "Could not read the advisory feed: the request timed out."
        : "Found 2 new advisories. Drafted one summary with the packages that need action.";
    }
    default: {
      return "Run finished.";
    }
  }
};

const stepsFor = (
  automationId: string,
  status: SessionStatus
): PrototypeRunStep[] => {
  if (status === "running") {
    return automationId === "docs-link-check"
      ? [
          { label: "Opened docs.example.com", state: "done" },
          { label: "Checking 248 pages", state: "running" },
        ]
      : [
          { label: "Started the task", state: "done" },
          { label: "Working on the task", state: "running" },
        ];
  }

  if (automationId === "nightly-build-check") {
    if (status === "error") {
      return [
        { label: "Read the latest CI run", state: "done" },
        {
          detail: "3 failed in apps/web/checkout",
          label: "Ran integration tests",
          state: "error",
        },
        { label: "Summarized the failure", state: "done" },
      ];
    }

    return [
      { label: "Read the latest CI run", state: "done" },
      { label: "Ran integration tests", state: "done" },
      { label: "Wrote the result", state: "done" },
    ];
  }

  if (automationId === "dependency-audit") {
    if (status === "error") {
      return [
        { label: "Queried the advisory database", state: "error" },
        { label: "Wrote the failure summary", state: "done" },
      ];
    }

    return [
      { label: "Queried the advisory database", state: "done" },
      { label: "Opened 2 issues", state: "done" },
    ];
  }

  if (automationId === "release-notes-draft") {
    if (status === "wait_review") {
      return [
        { label: "Read 8 merged pull requests", state: "done" },
        { label: "Drafted 12 release notes", state: "done" },
        {
          label: "Waiting for approval to publish",
          state: "wait_review",
        },
      ];
    }

    return [
      { label: "Read merged pull requests", state: "done" },
      { label: "Drafted release notes", state: "done" },
    ];
  }

  if (automationId === "weekly-planning-digest") {
    if (status === "error") {
      return [
        { label: "Read open reviews and issues", state: "error" },
        { label: "Wrote the failure summary", state: "done" },
      ];
    }

    return [
      { label: "Read open reviews and issues", state: "done" },
      { label: "Wrote the weekly digest", state: "done" },
    ];
  }

  if (automationId === "docs-link-check") {
    if (status === "error") {
      return [{ label: "Fetching docs.example.com", state: "error" }];
    }

    return [
      { label: "Opened docs.example.com", state: "done" },
      { label: "Checked 248 pages", state: "done" },
    ];
  }

  if (automationId === "customer-follow-up") {
    return [
      { label: "Scanned open customer conversations", state: "done" },
      { label: "Drafted 3 follow-ups", state: "done" },
    ];
  }

  if (automationId === "security-digest") {
    return [
      { label: "Read the advisory feed", state: "done" },
      { label: "Drafted the summary", state: "done" },
    ];
  }

  return [{ label: "Completed the task", state: "done" }];
};

const outputFor = (
  automationId: string,
  status: SessionStatus
): PrototypeRun["output"] => {
  if (automationId === "nightly-build-check" && status === "error") {
    return {
      label: "Test output",
      text: [
        "FAIL apps/web/src/checkout/cart.test.tsx",
        "  › keeps the promo code after a page refresh",
        "  AssertionError: expected 19.99 to be 17.99",
        "",
        "Test Files  1 failed (1)",
        "Tests       3 failed | 211 passed (214)",
      ].join("\n"),
    };
  }

  if (automationId === "dependency-audit" && status === "error") {
    return {
      label: "Error",
      text: "ETIMEDOUT registry.npmjs.org:443 after 30000 ms",
    };
  }

  if (automationId === "weekly-planning-digest" && status === "error") {
    return {
      label: "Error",
      text: "Error: connection closed before the board returned a response.",
    };
  }

  if (automationId === "docs-link-check" && status === "error") {
    return {
      label: "Error",
      text: "HTTP 503 Service Unavailable from docs.example.com.",
    };
  }

  return undefined;
};

const durationFor = (
  automationId: string,
  status: SessionStatus,
  index: number
): number | null => {
  if (status === "running" || status === "wait_review") {
    return null;
  }

  if (automationId === "nightly-build-check") {
    return 134_000 + (index % 4) * 9000;
  }

  if (automationId === "docs-link-check") {
    return 95_000 + (index % 3) * 8000;
  }

  return 54_000 + (index % 5) * 13_000;
};

const makeRun = (
  automation: PrototypeAutomation,
  input: {
    readonly id: string;
    readonly index: number;
    readonly startedAt: number;
    readonly status: SessionStatus;
    readonly trigger: "scheduled" | "manual";
    readonly sessionId: string;
  }
): PrototypeRun => {
  const merged = automation.outputMode === "merged";
  const waiting = input.status === "wait_review";

  return {
    id: input.id,
    automationId: automation.id,
    sessionId: input.sessionId,
    merged,
    status: input.status,
    startedAt: input.startedAt,
    durationMs: durationFor(automation.id, input.status, input.index),
    trigger: input.trigger,
    summary: summaryFor(automation.id, input.status, input.index),
    steps: stepsFor(automation.id, input.status),
    output: outputFor(automation.id, input.status),
    approval: waiting
      ? {
          title: "Publish release notes",
          body: "Approve the 12 drafted notes to publish them to the internal changelog.",
        }
      : undefined,
  };
};

export const createPrototypeRuns = (
  automation: PrototypeAutomation,
  now: number
): PrototypeRun[] => {
  if (automation.id === "security-digest") {
    return [];
  }

  const times = occurrencesFor(automation.recurrence, now);
  const runs: PrototypeRun[] = [];
  const mergedSessionId = `session-${automation.id}`;

  for (const [index, startedAt] of times.entries()) {
    const status =
      automation.id === "docs-link-check" && index === times.length - 1
        ? "done"
        : statusFor(automation.id, index, times.length, startedAt, now);

    runs.push(
      makeRun(automation, {
        id: `${automation.id}-run-${index}`,
        index,
        sessionId:
          automation.outputMode === "merged"
            ? mergedSessionId
            : `session-${automation.id}-${index}`,
        startedAt,
        status,
        trigger: "scheduled",
      })
    );
  }

  if (automation.id === "release-notes-draft") {
    runs.push(
      makeRun(automation, {
        id: `${automation.id}-run-manual`,
        index: runs.length,
        sessionId: mergedSessionId,
        startedAt: now - 10 * MINUTE,
        status: "wait_review",
        trigger: "manual",
      })
    );
  }

  if (automation.id === "docs-link-check") {
    runs.push(
      makeRun(automation, {
        id: `${automation.id}-run-manual`,
        index: runs.length,
        sessionId: `session-${automation.id}-manual`,
        startedAt: now - 2 * MINUTE,
        status: "running",
        trigger: "manual",
      })
    );
  }

  return runs.toSorted((left, right) => right.startedAt - left.startedAt);
};

/** A run the reader started with `Run now`, shown while it is still going. */
export const createRunningManualRun = (
  automation: PrototypeAutomation,
  now: number
): PrototypeRun =>
  makeRun(automation, {
    id: `${automation.id}-run-manual-${now}`,
    index: automation.runs.length,
    sessionId:
      automation.outputMode === "merged"
        ? `session-${automation.id}`
        : `session-${automation.id}-manual-${now}`,
    startedAt: now,
    status: "running",
    trigger: "manual",
  });

/** The same manual run after the prototype's short fake run settles. */
export const completeManualRun = (
  automation: PrototypeAutomation,
  run: PrototypeRun
): PrototypeRun => ({
  ...makeRun(automation, {
    id: run.id,
    index: automation.runs.length,
    sessionId: run.sessionId,
    startedAt: run.startedAt,
    status: "done",
    trigger: "manual",
  }),
  durationMs: 1200,
});
