import type { Meta, StoryObj } from "@storybook/react-vite";
import type {
  TraceOverview,
  TraceSpanDetail,
  TraceSpanRecord,
} from "@workspace/agent-client";
import * as React from "react";

import { TraceWorkbench } from "./trace-view";

const BASE = Date.parse("2026-12-30T14:32:04+08:00");

function makeSpan(
  overrides: Partial<TraceSpanRecord> & {
    spanId: string;
    kind: string;
    name: string;
  }
): TraceSpanRecord {
  const startedAt = overrides.startedAt ?? BASE;
  const durationMs = overrides.durationMs ?? 500;
  return {
    traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
    parentSpanId: null,
    sessionId: "story-session",
    rootSessionId: "story-session",
    status: "done",
    startedAt,
    endedAt: startedAt + durationMs,
    durationMs,
    waitMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    eventSeq: 1,
    ...overrides,
  };
}

const STORY_SPANS: readonly TraceSpanRecord[] = [
  makeSpan({
    spanId: "run-1",
    kind: "run",
    name: "main-run",
    startedAt: BASE,
    durationMs: 24_500,
    eventSeq: 1,
  }),
  makeSpan({
    spanId: "turn-1",
    parentSpanId: "run-1",
    turnId: "turn-1",
    kind: "turn",
    name: "turn",
    startedAt: BASE + 20,
    durationMs: 24_400,
    eventSeq: 2,
  }),
  makeSpan({
    spanId: "llm-retry",
    parentSpanId: "turn-1",
    turnId: "turn-1",
    kind: "llm.retry",
    name: "claude-sonnet-4",
    providerId: "anthropic",
    modelId: "claude-sonnet-4",
    status: "error",
    startedAt: BASE + 40,
    durationMs: 420,
    errorCode: "529",
    errorText: "Overloaded",
    attrs: { retryDelayMs: 600, retryIndex: 1, retryReason: "Overloaded" },
    eventSeq: 3,
  }),
  makeSpan({
    spanId: "llm-1",
    parentSpanId: "turn-1",
    turnId: "turn-1",
    kind: "llm",
    name: "claude-sonnet-4",
    modelId: "claude-sonnet-4",
    startedAt: BASE + 1060,
    durationMs: 2400,
    ttftMs: 380,
    tpotMs: 14.2,
    inputTokens: 12_400,
    outputTokens: 420,
    cacheReadTokens: 9800,
    totalTokens: 12_820,
    requestDigest: "8f3b21c4a9e74f218c",
    requestSummary: { messageCount: 6, sectionCount: 4, toolCount: 24 },
    eventSeq: 4,
  }),
  makeSpan({
    spanId: "tool-bash",
    parentSpanId: "llm-1",
    turnId: "turn-1",
    kind: "tool",
    name: "bash",
    actionCategory: "shell",
    startedAt: BASE + 3500,
    durationMs: 14_200,
    waitMs: 9800,
    outputBytes: 24_576,
    summary: "vp test run packages/server/tests/trace-e2e.test.ts",
    eventSeq: 5,
  }),
  makeSpan({
    spanId: "hook-pre",
    parentSpanId: "tool-bash",
    turnId: "turn-1",
    kind: "hook.pre",
    name: "workspace-guard",
    startedAt: BASE + 3510,
    durationMs: 45,
    eventSeq: 6,
  }),
  makeSpan({
    spanId: "wait-1",
    parentSpanId: "tool-bash",
    turnId: "turn-1",
    kind: "approval.wait",
    name: "bash",
    startedAt: BASE + 3560,
    durationMs: 9800,
    summary: "Waiting for Operator approval",
    eventSeq: 7,
  }),
  makeSpan({
    spanId: "exec-1",
    parentSpanId: "tool-bash",
    turnId: "turn-1",
    kind: "tool.exec",
    name: "bash",
    startedAt: BASE + 13_360,
    durationMs: 4320,
    outputBytes: 24_576,
    summary: "vp test run packages/server/tests/trace-e2e.test.ts",
    eventSeq: 8,
  }),
  makeSpan({
    spanId: "sub-1",
    parentSpanId: "llm-1",
    sessionId: "sub-explore-1",
    rootSessionId: "story-session",
    kind: "activity.subagent",
    name: "explore-1",
    startedAt: BASE + 17_800,
    durationMs: 5200,
    eventSeq: 9,
  }),
  makeSpan({
    spanId: "sub-llm-1",
    parentSpanId: "sub-1",
    sessionId: "sub-explore-1",
    rootSessionId: "story-session",
    kind: "llm",
    name: "claude-sonnet-4",
    providerId: "anthropic",
    modelId: "claude-sonnet-4",
    startedAt: BASE + 17_900,
    durationMs: 2100,
    ttftMs: 290,
    inputTokens: 6200,
    outputTokens: 310,
    cacheReadTokens: 4800,
    totalTokens: 6510,
    eventSeq: 10,
  }),
  makeSpan({
    spanId: "sidecar-title",
    parentSpanId: null,
    kind: "sidecar.title",
    name: "session-title",
    providerId: "anthropic",
    modelId: "claude-sonnet-4",
    startedAt: BASE + 23_100,
    durationMs: 540,
    inputTokens: 210,
    outputTokens: 16,
    totalTokens: 226,
    eventSeq: 11,
  }),
];

const STORY_OVERVIEW: TraceOverview = {
  sessionId: "story-session",
  title: "Verify trace view workbench",
  sessionKind: "main",
  startedAt: BASE,
  endedAt: BASE + 24_500,
  self: {
    scope: "self",
    wallDurationMs: 24_500,
    activeDurationMs: 14_700,
    waitTimeMs: 9800,
    modelTimeMs: 2820,
    toolTimeMs: 4320,
    toolWallTimeMs: 4320,
    hookAndJudgeTimeMs: 45,
    sidecarTimeMs: 540,
    spanCount: 9,
    retryCount: 1,
    errorCount: 1,
    tokens: {
      input: 12_610,
      output: 436,
      cacheRead: 9800,
      cacheWrite: 0,
      reasoning: 0,
      total: 13_046,
    },
    cacheHitRate: 0.777,
    avgTtftMs: 380,
    segments: [
      { key: "model", label: "Model", ms: 2820, tone: "model" },
      { key: "tools", label: "Tools", ms: 4320, tone: "tools" },
      { key: "hooks", label: "Hooks & Judge", ms: 45, tone: "hooks" },
      { key: "sidecar", label: "Sidecars", ms: 540, tone: "sidecar" },
      { key: "wait", label: "Approval wait", ms: 9800, tone: "wait" },
    ],
  },
  total: {
    scope: "total",
    wallDurationMs: 24_500,
    activeDurationMs: 14_700,
    waitTimeMs: 9800,
    modelTimeMs: 4920,
    toolTimeMs: 4320,
    toolWallTimeMs: 4320,
    hookAndJudgeTimeMs: 45,
    sidecarTimeMs: 540,
    spanCount: STORY_SPANS.length,
    retryCount: 1,
    errorCount: 1,
    tokens: {
      input: 18_810,
      output: 746,
      cacheRead: 14_600,
      cacheWrite: 0,
      reasoning: 0,
      total: 19_556,
    },
    cacheHitRate: 0.776,
    avgTtftMs: 335,
    segments: [
      { key: "model", label: "Model", ms: 4920, tone: "model" },
      { key: "tools", label: "Tools", ms: 4320, tone: "tools" },
      { key: "subagent", label: "Subagents", ms: 5200, tone: "subagent" },
      { key: "sidecar", label: "Sidecars", ms: 540, tone: "sidecar" },
      { key: "wait", label: "Approval wait", ms: 9800, tone: "wait" },
    ],
  },
  sidecars: [
    {
      kind: "sidecar.title",
      count: 1,
      durationMs: 540,
      totalTokens: 226,
      errorCount: 0,
    },
  ],
  subagents: [
    {
      sessionId: "sub-explore-1",
      name: "explore-1",
      status: "done",
      durationMs: 5200,
      totalTokens: 6510,
      cacheHitRate: 0.774,
      spanCount: 2,
      errorCount: 0,
    },
  ],
  byActionCategory: [
    {
      category: "shell",
      count: 1,
      durationMs: 14_200,
      errorCount: 0,
      outputBytes: 24_576,
    },
  ],
  slowestTools: [
    {
      spanId: "tool-bash",
      sessionId: "story-session",
      turnId: "turn-1",
      kind: "tool",
      name: "bash",
      status: "done",
      durationMs: 14_200,
      totalTokens: 0,
      outputBytes: 24_576,
      summary: "vp test run packages/server/tests/trace-e2e.test.ts",
    },
  ],
  largestOutputs: [
    {
      spanId: "exec-1",
      sessionId: "story-session",
      turnId: "turn-1",
      kind: "tool.exec",
      name: "bash",
      status: "done",
      durationMs: 4320,
      totalTokens: 0,
      outputBytes: 24_576,
    },
  ],
  expensiveTurns: [],
  recentErrors: [],
  activeSpans: [],
};

function detailForSpan(
  span: TraceSpanRecord | null
): TraceSpanDetail | undefined {
  if (span === null) {
    return undefined;
  }
  if (span.spanId === "tool-bash" || span.spanId === "exec-1") {
    return {
      span,
      toolInput: {
        command: "vp test run packages/server/tests/trace-e2e.test.ts",
      },
      toolOutput: "✓ packages/server/tests/trace-e2e.test.ts (4 tests) 1326ms",
      toolOutputBytes: 24_576,
      toolOutputTruncated: true,
    };
  }
  if (span.kind === "llm") {
    return {
      span,
      request: {
        model: "claude-sonnet-4",
        providerId: "anthropic",
        approvalPolicy: "edit",
        promptBytes: 8420,
        toolsBytes: 12_300,
        summary: { messageCount: 6, sectionCount: 4, toolCount: 24 },
        promptSections: [
          {
            id: "core-instructions",
            priority: 10,
            bytes: 3420,
            content: "You are a helpful coding agent.",
          },
          {
            id: "trace-tools:guidance",
            priority: 50,
            bytes: 680,
            content:
              "Use trace-overview, trace-query, and trace-inspect to inspect session performance.",
          },
        ],
        toolNames: ["read-file", "bash", "trace-overview", "trace-query"],
      },
    };
  }
  return { span };
}

function WorkbenchStoryShell() {
  const [selected, setSelected] = React.useState<TraceSpanRecord | null>(null);
  return (
    <div className="h-[680px] w-full overflow-hidden rounded-lg border border-border bg-background">
      <TraceWorkbench
        onSelectedSpanChange={setSelected}
        overview={STORY_OVERVIEW}
        selectedDetail={detailForSpan(selected)}
        spans={STORY_SPANS}
      />
    </div>
  );
}

const meta: Meta<typeof WorkbenchStoryShell> = {
  component: WorkbenchStoryShell,
  title: "Session Panel/Trace View",
};

export default meta;

type Story = StoryObj<typeof WorkbenchStoryShell>;

export const Default: Story = {};
