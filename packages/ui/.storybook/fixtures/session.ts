import type {
  AgentUserTurn,
  JobOutputStreamEvent,
  BranchMetrics,
  ContextBreakdown,
  InboxItem,
  RunProgressSnapshot,
  SessionBackgroundActivities,
} from "@workspace/agent-client";
import { ModelEffort } from "@workspace/shared/constants";

import type { QuestionnairePart } from "../../src/blocks/approval/questionnaire";
import type { BackgroundActivityValue } from "../../src/blocks/background-activity/context";
import type { AgentCommand, AgentSkill } from "../../src/blocks/composer";
import type { ProjectSummary } from "../../src/blocks/projects/project-dialog";
import type { ModelOption } from "../../src/lib/models";
import {
  backgroundActivityCounts,
  emptyBackgroundActivities,
  groupBackgroundActivitiesByKind,
} from "../../src/lib/session/background-activity";

/** A callback that does nothing, for a story that only draws a state. */
export const noop = (): void => {
  // A story draws a state; it reports no action.
};

/** The commands the editor offers after `@`. */
export const commands: AgentCommand[] = [
  {
    description: "Compact the context of this chat",
    id: "compact",
    name: "compact",
    type: "command",
  },
];

/** A session with no skill installed. */
export const skills: AgentSkill[] = [];

const MODEL_REF = { modelId: "deepseek-v4", providerId: "deepseek" } as const;

/** The Model a session runs with, and a second one the reader can pick. */
export const models: ModelOption[] = [
  {
    acceptsImage: true,
    context: 100_000,
    name: "DeepSeek V4",
    providerId: "deepseek",
    providerName: "DeepSeek",
    providerIcon: "deepseek-color",
    reasoning: true,
    ref: MODEL_REF,
  },
  {
    acceptsImage: false,
    context: 200_000,
    name: "Qwen3 Coder",
    providerId: "qwen",
    providerName: "Qwen",
    providerIcon: "qwen-color",
    reasoning: false,
    ref: { modelId: "qwen3-coder", providerId: "qwen" },
  },
];

export const selectedModel = MODEL_REF;

export const effort = ModelEffort.Default;

export const projects: ProjectSummary[] = [
  {
    additionalDirs: [],
    id: "project-aify-zero",
    name: "aify-zero",
    primaryDir: "/home/ubuntu/aify-zero",
  },
  {
    additionalDirs: [],
    id: "project-ui-kit",
    name: "ui-kit",
    primaryDir: "/home/ubuntu/ui-kit",
  },
];

const usage = {
  inputTokenDetails: {
    cacheReadTokens: 40_000,
    cacheWriteTokens: 5000,
    noCacheTokens: 20_000,
  },
  inputTokens: 65_000,
  outputTokenDetails: { reasoningTokens: 1000, textTokens: 4000 },
  outputTokens: 5000,
  totalTokens: 70_000,
};

/** The cumulative facts of a branch that has run a few turns. */
const metrics: BranchMetrics = {
  durationMs: 8000,
  modelTimeMs: 6000,
  outputStreamMs: 4000,
  outputTokensPerSecond: 25,
  stepCount: 3,
  ttftCount: 2,
  ttftSumMs: 600,
  toolTimeMs: 2000,
  turnCount: 2,
  usage,
};

export { metrics };

/** A Context Breakdown that sums to the footprint of the next prompt. */
export const breakdown: ContextBreakdown = {
  categories: [
    {
      items: [
        {
          kind: "instructionsSection",
          name: "core-instructions:rules",
          share: 0.075,
          tokens: 3000,
        },
        { kind: "baseInstructions", share: 0.025, tokens: 1000 },
      ],
      key: "systemPrompt",
      share: 0.1,
      tokens: 4000,
    },
    {
      items: [
        {
          kind: "contextFile",
          name: "/home/ubuntu/aify-zero/AGENTS.md",
          share: 0.1,
          tokens: 4000,
        },
      ],
      key: "contextFiles",
      share: 0.1,
      tokens: 4000,
    },
    {
      items: [
        { kind: "skillsIndex", count: 12, share: 0.05, tokens: 2000 },
        {
          kind: "loadedSkill",
          count: 2,
          name: "tdd",
          share: 0.0125,
          tokens: 500,
        },
      ],
      key: "skills",
      share: 0.0625,
      tokens: 2500,
    },
    {
      items: [
        { kind: "builtinTools", count: 14, share: 0.05, tokens: 2000 },
        {
          kind: "mcpServer",
          count: 2,
          name: "linear",
          share: 0.05,
          tokens: 2000,
        },
      ],
      key: "tools",
      share: 0.1,
      tokens: 4000,
    },
    {
      items: [
        { kind: "userMessages", share: 0.2, tokens: 8000 },
        { kind: "assistantReplies", share: 0.35, tokens: 14_000 },
        { kind: "toolCalls", share: 0.0875, tokens: 3500 },
      ],
      key: "messages",
      share: 0.6375,
      tokens: 25_500,
    },
  ],
  totalTokens: 40_000,
};

/** One user turn, as the inbox holds it. */
const userTurn = (text: string): AgentUserTurn => {
  const now = Date.now();

  return {
    content: [
      {
        content: [{ createdAt: now, text, type: "text" }],
        createdAt: now,
        id: `step-${text.length}-${now}`,
        status: "done",
        type: "user",
      },
    ],
    createdAt: now,
    id: `turn-${text.length}-${now}`,
    status: "done",
    type: "user",
  };
};

/** The items the server holds for the next run. */
export const inboxItems: InboxItem[] = [
  {
    content: userTurn("Run the tests on the composer block."),
    createdAt: Date.now() - 120_000,
    dedupeKey: "queued-1",
    deliverAt: "run-boundary",
    id: "inbox-1",
    kind: "user-message",
    payload: { model: MODEL_REF },
    seq: 1,
    sessionId: "session-story",
  },
  {
    content: userTurn("Then check the narrow layout."),
    createdAt: Date.now() - 60_000,
    dedupeKey: "queued-2",
    deliverAt: "step-boundary",
    id: "inbox-2",
    kind: "user-message",
    payload: { model: MODEL_REF },
    seq: 2,
    sessionId: "session-story",
  },
];

/** Background work in every kind, as one session snapshot. */
export const activities = (): SessionBackgroundActivities => {
  const now = Date.now();

  return {
    ...emptyBackgroundActivities(),
    jobs: [
      {
        id: "job-1",
        kind: "shell",
        label: "pnpm test",
        outputBytes: 2048,
        spillPaths: [],
        startedAt: now - 95_000,
        status: "running",
      },
      {
        id: "job-2",
        kind: "build",
        label: "pnpm build",
        outputBytes: 8192,
        spillPaths: [],
        startedAt: now - 240_000,
        finishedAt: now - 30_000,
        status: "completed",
      },
    ],
    subagents: [
      {
        createdAt: now - 180_000,
        description: "Find which stories a block needs",
        name: "Stories scout",
        runningSince: now - 120_000,
        sessionId: "subagent-1",
        status: "running",
        subagentType: "explore",
        updatedAt: now - 5000,
      },
    ],
    timers: [
      {
        createdAt: now - 600_000,
        dueAt: now + 300_000,
        id: "timer-1",
        note: "Report the composer states",
      },
    ],
  };
};

/** Background work with a Subagent that waits on one Tool decision. */
export const waitingActivities = (): SessionBackgroundActivities => {
  const now = Date.now();

  return {
    ...activities(),
    subagents: [
      {
        createdAt: now - 60_000,
        description: "Find which stories a block needs",
        name: "Stories scout",
        runningSince: now - 50_000,
        sessionId: "subagent-1",
        status: "wait_review",
        subagentType: "explore",
        updatedAt: now,
        pendingApprovals: [
          {
            approvalId: "approval-mcp-held",
            createdAt: now,
            inputText: JSON.stringify({ issue: "AIFYO-269" }, null, 2),
            requestReason: "This MCP tool sits outside the Fast Path.",
            descriptor: {
              suggestion: {
                rule: {
                  kind: "mcp",
                  serverName: "github",
                  toolName: "mcp__github__get_issue",
                },
                persistentScope: "project",
              },
            },
            stepId: "step-1",
            toolCallId: "call-mcp-held",
            toolName: "mcp__github__get_issue",
            turnId: "turn-1",
          },
        ],
      },
    ],
  };
};

/** A sample active Run Progress snapshot for Background Dock stories. */
export const sampleRunProgress = (): RunProgressSnapshot => ({
  phase: "active",
  summary: "Running tests",
  summaryRule: { category: "test" },
  completed: 3,
  total: 6,
  source: "rules",
  revision: 3,
  updatedAt: Date.now(),
  items: [
    {
      id: "explore:runner.ts",
      label: "Inspecting src/runner.ts",
      status: "done",
      rule: { category: "explore", target: "src/runner.ts" },
    },
    {
      id: "edit:run-progress.ts",
      label: "Editing builtin/run-progress.ts",
      status: "done",
      rule: { category: "edit", target: "builtin/run-progress.ts" },
    },
    {
      id: "edit:activity-dock.tsx",
      label: "Editing background-activity/activity-dock.tsx",
      status: "done",
      rule: {
        category: "edit",
        target: "background-activity/activity-dock.tsx",
      },
    },
    {
      id: "test:vp test",
      label: "Running tests",
      status: "in_progress",
      rule: { category: "test" },
    },
    {
      id: "command:vp check",
      label: "Running vp check",
      status: "pending",
      rule: { category: "command", target: "vp check" },
    },
    {
      id: "tool:summarize",
      label: "Running tool",
      status: "pending",
      rule: { category: "tool" },
    },
  ],
});

/** A background activity value a story passes to the block. */
export const backgroundActivity = (
  snapshot: SessionBackgroundActivities = activities(),
  runProgress?: RunProgressSnapshot
): BackgroundActivityValue => ({
  activities: snapshot,
  ...(runProgress === undefined ? {} : { runProgress }),
  controls: {
    cancelTimer: noop,
    killJob: noop,
    pending: new Set(),
    respondSubagentApproval: () => Promise.resolve(false),
    stopSubagent: noop,
  },
  counts: backgroundActivityCounts(snapshot),
  groups: groupBackgroundActivitiesByKind(snapshot),
  loaded: true,
  openJobOutput: () => Promise.resolve(emptyJobOutput()),
  openPanel: noop,
  refresh: noop,
  selectSubagent: noop,
});

/** A job output stream with no chunk: a story never opens a stream. */
const emptyJobOutput = (): ReadableStream<JobOutputStreamEvent> =>
  new ReadableStream<JobOutputStreamEvent>({
    start(controller) {
      controller.close();
    },
  });

/** A value with nothing running. */
export const idleActivity = (): BackgroundActivityValue =>
  backgroundActivity(emptyBackgroundActivities());

/** The questionnaire that takes the Composer's place. */
export const pendingQuestionnaire = (): QuestionnairePart =>
  ({
    approval: { createdAt: Date.now(), id: "approval-1", isAutomatic: false },
    input: {
      description: "The run needs one decision before it continues.",
      questions: [
        {
          allowOther: true,
          choices: [
            { label: "Keep it local", value: "local" },
            { label: "Open a pull request", value: "pull-request" },
          ],
          id: "release",
          prompt: "How should the change land?",
        },
      ],
      title: "One question",
    },
    rawInput: "",
    state: "approval-requested",
    toolCallId: "call-1",
    type: "tool-questionnaire",
  }) as QuestionnairePart;
