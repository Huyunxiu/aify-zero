import type {
  AutomationOutputMode,
  RecurrenceRule,
} from "@workspace/agent-client";

import { nextDueFor } from "../prototype-data";

export const BOT_NAMES = ["Aify", "Review Bot", "Docs Bot"] as const;

export const PROJECT_NAMES = [
  "Web app",
  "Design System",
  "Infrastructure",
] as const;

export const MODEL_NAMES = ["Prototype fast", "Prototype reasoning"] as const;

export const PROTOTYPE_TIME_ZONE = "Asia/Shanghai";

export const PRIMARY_AUTOMATION_ID = "nightly-build-check";

export type ApprovalPolicy = "auto" | "edit" | "readonly" | "unrestricted";

export type RunStatus =
  | "completed"
  | "failed"
  | "running"
  | "skipped"
  | "waiting";

export type RunStep = {
  duration: string;
  input: string;
  tool: string;
};

export type ApprovalBlock = {
  afterApprove: string;
  afterApproveSummary: string;
  afterDeny: string;
  afterDenySummary: string;
  cwd?: string;
  input: string;
  kind: "approval";
  reason?: string;
  state: "approved" | "denied" | "pending";
  toolName: string;
};

export type RunBlock =
  | ApprovalBlock
  | { kind: "prompt"; text: string }
  | { kind: "steps"; steps: RunStep[] }
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "error"; text: string }
  | { kind: "skipped"; text: string }
  | { kind: "user"; text: string }
  | { kind: "reply"; text: string };

export type Run = {
  at: number;
  blocks: RunBlock[];
  durationMs: number | null;
  id: string;
  status: RunStatus;
  summary: string;
  title: string;
};

export type AutomationDetail = {
  approvalPolicy: ApprovalPolicy;
  bot: string;
  dueAt: number;
  enabled: boolean;
  id: string;
  model: string | null;
  name: string;
  outputMode: AutomationOutputMode;
  project: string | null;
  prompt: string;
  recurrence: RecurrenceRule;
  runs: Run[];
};

/** What the editor writes back. The run history stays with the Automation. */
export type AutomationDraft = {
  approvalPolicy: ApprovalPolicy;
  bot: string;
  model: string | null;
  name: string;
  outputMode: AutomationOutputMode;
  project: string | null;
  prompt: string;
  recurrence: RecurrenceRule;
};

const PROMPT_NIGHTLY =
  "Check that the nightly build passed. Report the failing job and the first broken test. If the build failed, open an issue with the failure details.";
const PROMPT_DEPENDENCY =
  "Look for dependency updates with security advisories. Open one issue per affected package.";
const PROMPT_RELEASE =
  "Draft release notes from the merged pull requests since the last tag. Keep each item to one line.";
const PROMPT_DOCS =
  "Crawl the documentation site and list broken internal links. Group findings by page.";

/**
 * The latest moment the rule allows at or before now, in the machine's zone.
 * Runs line up with the schedule a person reads in the header.
 */
const previousScheduled = (
  now: number,
  at: string,
  weekdays: readonly number[] = []
): number => {
  const [hour = 0, minute = 0] = at.split(":").map(Number);
  const date = new Date(now);

  date.setHours(hour, minute, 0, 0);

  if (date.getTime() > now) {
    date.setDate(date.getDate() - 1);
  }

  if (weekdays.length > 0) {
    let guard = 0;

    while (
      !weekdays.includes(date.getDay() === 0 ? 7 : date.getDay()) &&
      guard < 8
    ) {
      date.setDate(date.getDate() - 1);
      guard += 1;
    }
  }

  return date.getTime();
};

const daysBefore = (value: number, days: number): number =>
  value - days * 86_400_000;

const hoursBefore = (value: number, hours: number): number =>
  value - hours * 3_600_000;

const sixHourBlock = (now: number): number =>
  Math.floor(now / 21_600_000) * 21_600_000;

/** Every run carries the instruction that fired it. */
const withPrompt = (runs: Run[], prompt: string): Run[] =>
  runs.map((run) => ({
    ...run,
    blocks: [{ kind: "prompt", text: prompt }, ...run.blocks],
  }));

const daily = (at: string): RecurrenceRule => ({
  at,
  timeZone: PROTOTYPE_TIME_ZONE,
  type: "daily",
});

const weekly = (weekdays: number[], at: string): RecurrenceRule => ({
  at,
  timeZone: PROTOTYPE_TIME_ZONE,
  type: "weekly",
  weekdays,
});

const interval = (everyHours: number): RecurrenceRule => ({
  everySeconds: everyHours * 3600,
  type: "interval",
});

const primaryRuns = (now: number): Run[] => [
  {
    at: previousScheduled(now, "09:00"),
    blocks: [
      {
        kind: "steps",
        steps: [
          {
            duration: "1.2s",
            input: "gh run list --workflow nightly.yml --limit 1",
            tool: "bash",
          },
          {
            duration: "3.8s",
            input: "gh run view 4821 --log-failed",
            tool: "bash",
          },
        ],
      },
      {
        kind: "text",
        text: "The nightly build failed. The failing job is `test (packages/db)`. The first broken test is `migrations › applies 0042_add_automation_index`.",
      },
      {
        kind: "code",
        text: 'Expected column "automation_id" to exist in "session"\n  at packages/db/src/__tests__/migrate.test.ts:118',
      },
      {
        kind: "text",
        text: "I can open an issue on `acme/webapp` with the failing job and the log excerpt.",
      },
      {
        afterApprove:
          "Opened issue #128 on acme/webapp with the failing job and the log excerpt.",
        afterApproveSummary: "Opened issue #128 for the failed build.",
        afterDeny:
          "Understood. I did not open an issue. The failure details stay in this session.",
        afterDenySummary: "No issue opened. Failure details stay here.",
        input:
          'gh issue create --repo acme/webapp \\\n  --title "Nightly build failed: db migration tests" \\\n  --body "Job test (packages/db) failed in run 4821. First broken test: migrations › applies 0042_add_automation_index."',
        kind: "approval",
        cwd: "/workspace/web-app",
        state: "pending",
        toolName: "bash",
      },
    ],
    durationMs: null,
    id: "nightly-build-check-run-1",
    status: "waiting",
    summary: "Waiting for approval to open an issue",
    title: "Nightly build failed: db migration tests",
  },
  {
    at: daysBefore(previousScheduled(now, "09:00"), 1),
    blocks: [
      {
        kind: "steps",
        steps: [
          {
            duration: "0.9s",
            input: "gh run list --workflow nightly.yml --limit 1",
            tool: "bash",
          },
          {
            duration: "1.4s",
            input: "gh run view 4809 --json jobs",
            tool: "bash",
          },
        ],
      },
      {
        kind: "text",
        text: "The nightly build passed. All 14 jobs are green and no flaky retries were reported. Nothing needs your attention.",
      },
    ],
    durationMs: 41_000,
    id: "nightly-build-check-run-2",
    status: "completed",
    summary: "All 14 jobs green. No regressions found.",
    title: "Nightly build passed",
  },
  {
    at: daysBefore(previousScheduled(now, "09:00"), 2),
    blocks: [
      {
        kind: "steps",
        steps: [
          {
            duration: "1.1s",
            input: "gh run list --workflow nightly.yml --limit 1",
            tool: "bash",
          },
          {
            duration: "4.2s",
            input: "gh run view 4788 --log-failed",
            tool: "bash",
          },
        ],
      },
      {
        kind: "text",
        text: "The nightly build failed in `test (packages/ui)`. The first broken test is `dialog › keeps focus in the prompt field`. The latest commit on main changed the focus trap.",
      },
      {
        kind: "code",
        text: "Expected element <textarea> to have focus\n  at packages/ui/src/components/dialog.test.ts:64",
      },
    ],
    durationMs: 58_000,
    id: "nightly-build-check-run-3",
    status: "completed",
    summary: "Reported the failing test in this session.",
    title: "Nightly build failed: dialog focus",
  },
  {
    at: daysBefore(previousScheduled(now, "09:00"), 3),
    blocks: [
      {
        kind: "skipped",
        text: "This firing was skipped because the previous run was still going. Isolated output starts one run at a time.",
      },
    ],
    durationMs: null,
    id: "nightly-build-check-run-4",
    status: "skipped",
    summary: "The previous run was still going.",
    title: "Nightly build check skipped",
  },
];

const dependencyRuns = (now: number): Run[] => [
  {
    at: previousScheduled(now, "14:00"),
    blocks: [
      {
        kind: "steps",
        steps: [
          {
            duration: "6.7s",
            input: "pnpm audit --json",
            tool: "bash",
          },
        ],
      },
      {
        kind: "text",
        text: "Found two advisories with a fix available: `lodash` 4.17.20 (high) and `undici` 5.28.0 (moderate). The auto-approval policy allowed the issue calls. Opened one issue per package: #131 and #132.",
      },
    ],
    durationMs: 33_000,
    id: "dependency-audit-run-1",
    status: "completed",
    summary: "Opened issues #131 and #132.",
    title: "Two advisories found",
  },
  {
    at: daysBefore(previousScheduled(now, "14:00"), 1),
    blocks: [
      {
        kind: "steps",
        steps: [
          {
            duration: "5.9s",
            input: "pnpm audit --json",
            tool: "bash",
          },
        ],
      },
      {
        kind: "text",
        text: "No dependency has a security advisory with a fix available. Nothing to open.",
      },
    ],
    durationMs: 21_000,
    id: "dependency-audit-run-2",
    status: "completed",
    summary: "No new advisories. Nothing to open.",
    title: "No new advisories",
  },
];

const releaseRuns = (now: number): Run[] => [
  {
    at: previousScheduled(now, "16:00", [4]),
    blocks: [
      {
        kind: "steps",
        steps: [
          {
            duration: "0.6s",
            input: "git log v2.13..HEAD --merges --oneline",
            tool: "bash",
          },
          {
            duration: "2.1s",
            input: "gh pr list --state merged --search merged:>=2026-12-13",
            tool: "bash",
          },
        ],
      },
      {
        kind: "text",
        text: "Drafted the v2.14 release notes in this session. Nine merged pull requests: three under Highlights and six under Fixes. Each item is one line.",
      },
    ],
    durationMs: 46_000,
    id: "release-notes-draft-run-1",
    status: "completed",
    summary: "Nine merged pull requests drafted.",
    title: "Release notes for v2.14",
  },
  {
    at: daysBefore(previousScheduled(now, "16:00", [4]), 7),
    blocks: [
      {
        kind: "steps",
        steps: [
          {
            duration: "1.3s",
            input: "gh pr list --state merged --search merged:>=2026-12-06",
            tool: "bash",
          },
        ],
      },
      {
        kind: "text",
        text: "Drafted the v2.13 release notes in this session. Seven merged pull requests, each on one line.",
      },
    ],
    durationMs: 39_000,
    id: "release-notes-draft-run-2",
    status: "completed",
    summary: "Seven merged pull requests drafted.",
    title: "Release notes for v2.13",
  },
];

const docsRuns = (now: number): Run[] => [
  {
    at: hoursBefore(sixHourBlock(now), 6),
    blocks: [
      {
        kind: "steps",
        steps: [
          {
            duration: "9.4s",
            input: "pnpm docs:link-check",
            tool: "bash",
          },
        ],
      },
      {
        kind: "text",
        text: "Found 3 broken internal links on 2 pages: `/guides/auth` → `/guides/tokens`, `/guides/auth` → `/reference/keys`, and `/changelog` → `/releases/v1`.",
      },
    ],
    durationMs: 27_000,
    id: "docs-link-check-run-1",
    status: "completed",
    summary: "Reported 3 broken links on 2 pages.",
    title: "3 broken links found",
  },
  {
    at: hoursBefore(sixHourBlock(now), 12),
    blocks: [
      {
        kind: "steps",
        steps: [
          {
            duration: "8.8s",
            input: "pnpm docs:link-check",
            tool: "bash",
          },
        ],
      },
      {
        kind: "text",
        text: "All internal links resolve. No broken links were found.",
      },
    ],
    durationMs: 19_000,
    id: "docs-link-check-run-2",
    status: "completed",
    summary: "All internal links resolve.",
    title: "No broken links",
  },
];

/** Creates the Automations that every variant starts with. */
export const createPrototypeAutomations = (now: number): AutomationDetail[] => [
  {
    approvalPolicy: "edit",
    bot: "Review Bot",
    dueAt: nextDueFor(daily("09:00"), now),
    enabled: true,
    id: PRIMARY_AUTOMATION_ID,
    model: null,
    name: "Nightly build check",
    outputMode: "isolated",
    project: "Web app",
    prompt: PROMPT_NIGHTLY,
    recurrence: daily("09:00"),
    runs: withPrompt(primaryRuns(now), PROMPT_NIGHTLY),
  },
  {
    approvalPolicy: "auto",
    bot: "Aify",
    dueAt: nextDueFor(daily("14:00"), now),
    enabled: true,
    id: "dependency-audit",
    model: "Prototype fast",
    name: "Dependency audit",
    outputMode: "isolated",
    project: "Infrastructure",
    prompt: PROMPT_DEPENDENCY,
    recurrence: daily("14:00"),
    runs: withPrompt(dependencyRuns(now), PROMPT_DEPENDENCY),
  },
  {
    approvalPolicy: "edit",
    bot: "Docs Bot",
    dueAt: nextDueFor(weekly([4], "16:00"), now),
    enabled: true,
    id: "release-notes-draft",
    model: null,
    name: "Release notes draft",
    outputMode: "merged",
    project: "Web app",
    prompt: PROMPT_RELEASE,
    recurrence: weekly([4], "16:00"),
    runs: withPrompt(releaseRuns(now), PROMPT_RELEASE),
  },
  {
    approvalPolicy: "readonly",
    bot: "Docs Bot",
    dueAt: nextDueFor(interval(6), now),
    enabled: false,
    id: "docs-link-check",
    model: null,
    name: "Docs link check",
    outputMode: "isolated",
    project: null,
    prompt: PROMPT_DOCS,
    recurrence: interval(6),
    runs: withPrompt(docsRuns(now), PROMPT_DOCS),
  },
];

export const pendingApprovalOf = (run: Run): ApprovalBlock | undefined =>
  run.blocks.find(
    (block): block is ApprovalBlock =>
      block.kind === "approval" && block.state === "pending"
  );

export const awaitingReviewCount = (automation: AutomationDetail): number =>
  automation.runs.filter((run) => pendingApprovalOf(run) !== undefined).length;

export const totalAwaitingReview = (
  automations: readonly AutomationDetail[]
): number =>
  automations.reduce(
    (count, automation) => count + awaitingReviewCount(automation),
    0
  );

export const findRun = (
  automation: AutomationDetail,
  runId: string | null
): Run | undefined =>
  runId === null ? undefined : automation.runs.find((run) => run.id === runId);

/** The run title reads as the sidebar reads it: stamp first, then summary. */
export const runHeading = (run: Run, stamp: string): string =>
  `${stamp} · ${run.title}`;

/**
 * Applies a person's answer to the one approval that holds the run.
 * The run finishes with the follow-up the block carries.
 */
export const answerApproval = (
  run: Run,
  approved: boolean,
  reason?: string
): Run => {
  const approval = run.blocks.find(
    (block): block is ApprovalBlock => block.kind === "approval"
  );

  if (approval === undefined || approval.state !== "pending") {
    return run;
  }

  const answered: ApprovalBlock = {
    ...approval,
    reason,
    state: approved ? "approved" : "denied",
  };
  const blocks = run.blocks.map((block) =>
    block === approval ? answered : block
  );

  blocks.push({
    kind: "text",
    text: approved ? approval.afterApprove : approval.afterDeny,
  });

  return {
    ...run,
    blocks,
    status: "completed",
    summary: approved
      ? approval.afterApproveSummary
      : approval.afterDenySummary,
  };
};

/** A manual run starts empty and fills in when the fake work finishes. */
export const createManualRun = (
  automation: AutomationDetail,
  id: string,
  now: number,
  title: string,
  summary: string
): Run => ({
  at: now,
  blocks: [{ kind: "prompt", text: automation.prompt }],
  durationMs: null,
  id,
  status: "running",
  summary,
  title,
});

export const finishManualRun = (
  run: Run,
  title: string,
  summary: string
): Run => ({
  ...run,
  blocks: [
    ...run.blocks,
    {
      kind: "steps",
      steps: [
        {
          duration: "1.0s",
          input: "git status --short",
          tool: "bash",
        },
        {
          duration: "2.4s",
          input: "pnpm test --silent",
          tool: "bash",
        },
      ],
    },
    {
      kind: "text",
      text: "The manual run finished. All checks passed and there are no regressions to report.",
    },
  ],
  durationMs: 3400,
  status: "completed",
  summary,
  title,
});
