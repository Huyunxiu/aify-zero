// @vitest-environment happy-dom

import type {
  AgentAssistantTurn,
  AgentToolSet,
  TraceOverview,
  TraceSpanDetail,
  TraceSpanRecord,
} from "@workspace/agent-client";
import { act, createElement } from "react";
import type * as React from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { TurnUsagePanel } from "../src/blocks/metrics/turn-usage";
import {
  initialPanelState,
  panelReducer,
} from "../src/blocks/session-panel/tabs";
import {
  formatBytes,
  formatDuration,
} from "../src/blocks/session-panel/trace-view/trace-format";
import {
  buildSpanForest,
  computeFilterCounts,
  flattenForest,
  querySpanForest,
  resolveFocusSpanId,
} from "../src/blocks/session-panel/trace-view/trace-tree";
import type { TraceSpanNode } from "../src/blocks/session-panel/trace-view/trace-tree";
import { TraceWorkbench } from "../src/blocks/session-panel/trace-view/trace-view";
import { describeTab, PICKABLE_VIEWS } from "../src/blocks/session-panel/views";
import { i18n } from "../src/i18n";

const BASE_TIME = 1_735_560_000_000;

function spanFixture(
  overrides: Partial<TraceSpanRecord> & {
    spanId: string;
    kind: string;
    name: string;
  }
): TraceSpanRecord {
  const startedAt = overrides.startedAt ?? BASE_TIME;
  const durationMs = overrides.durationMs ?? 500;
  return {
    traceId: "00000000000000000000000000000001",
    parentSpanId: null,
    sessionId: "sess-1",
    rootSessionId: "sess-1",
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

let cleanup: (() => void) | undefined;

function flatIds(nodes: readonly TraceSpanNode[]): string[] {
  return flattenForest(nodes).map(({ node }) => node.id);
}

function mountWorkbench(
  props: Partial<React.ComponentProps<typeof TraceWorkbench>> = {}
): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <TraceWorkbench
        overview={SAMPLE_OVERVIEW}
        spans={SAMPLE_SPANS}
        {...props}
      />
    );
  });

  cleanup = () => {
    act(() => {
      root.unmount();
    });
    container.remove();
  };
  return container;
}

const SAMPLE_SPANS: readonly TraceSpanRecord[] = [
  spanFixture({
    spanId: "sp-run",
    kind: "run",
    name: "main-run",
    startedAt: BASE_TIME,
    durationMs: 18_000,
    eventSeq: 1,
  }),
  spanFixture({
    spanId: "sp-turn-1",
    parentSpanId: "sp-run",
    turnId: "turn-1",
    kind: "turn",
    name: "turn",
    startedAt: BASE_TIME + 10,
    durationMs: 17_900,
    eventSeq: 2,
  }),
  spanFixture({
    spanId: "sp-retry",
    parentSpanId: "sp-turn-1",
    turnId: "turn-1",
    kind: "llm.retry",
    name: "claude-sonnet",
    status: "error",
    startedAt: BASE_TIME + 20,
    durationMs: 420,
    errorCode: "503",
    errorText: "Service Unavailable",
    attrs: { retryDelayMs: 500, retryIndex: 1 },
    eventSeq: 3,
  }),
  spanFixture({
    spanId: "sp-llm-1",
    parentSpanId: "sp-turn-1",
    turnId: "turn-1",
    kind: "llm",
    name: "claude-sonnet",
    startedAt: BASE_TIME + 950,
    durationMs: 1800,
    ttftMs: 320,
    inputTokens: 4000,
    outputTokens: 350,
    cacheReadTokens: 3000,
    totalTokens: 4350,
    eventSeq: 4,
  }),
  spanFixture({
    spanId: "sp-tool-bash",
    parentSpanId: "sp-llm-1",
    turnId: "turn-1",
    kind: "tool",
    name: "bash",
    actionCategory: "shell",
    startedAt: BASE_TIME + 2800,
    durationMs: 13_200,
    waitMs: 10_000,
    outputBytes: 18_432,
    summary: "vp test run",
    eventSeq: 5,
  }),
  spanFixture({
    spanId: "sp-wait",
    parentSpanId: "sp-tool-bash",
    turnId: "turn-1",
    kind: "approval.wait",
    name: "bash",
    startedAt: BASE_TIME + 2850,
    durationMs: 10_000,
    eventSeq: 6,
  }),
  spanFixture({
    spanId: "sp-exec",
    parentSpanId: "sp-tool-bash",
    turnId: "turn-1",
    kind: "tool.exec",
    name: "bash",
    startedAt: BASE_TIME + 12_850,
    durationMs: 3150,
    outputBytes: 18_432,
    eventSeq: 7,
  }),
  spanFixture({
    spanId: "sp-sidecar",
    parentSpanId: null,
    kind: "sidecar.title",
    name: "session-title",
    startedAt: BASE_TIME + 16_500,
    durationMs: 620,
    inputTokens: 120,
    outputTokens: 12,
    totalTokens: 132,
    eventSeq: 8,
  }),
];

const SAMPLE_OVERVIEW: TraceOverview = {
  sessionId: "sess-1",
  title: "Investigate trace timing",
  sessionKind: "main",
  startedAt: BASE_TIME,
  endedAt: BASE_TIME + 18_000,
  self: {
    scope: "self",
    wallDurationMs: 18_000,
    activeDurationMs: 8000,
    waitTimeMs: 10_000,
    modelTimeMs: 2220,
    toolTimeMs: 3150,
    toolWallTimeMs: 3150,
    hookAndJudgeTimeMs: 0,
    sidecarTimeMs: 620,
    spanCount: SAMPLE_SPANS.length,
    retryCount: 1,
    errorCount: 1,
    tokens: {
      input: 4120,
      output: 362,
      cacheRead: 3000,
      cacheWrite: 0,
      reasoning: 0,
      total: 4482,
    },
    cacheHitRate: 0.728,
    avgTtftMs: 320,
    segments: [
      { key: "model", label: "Model", ms: 2220, tone: "model" },
      { key: "tools", label: "Tools", ms: 3150, tone: "tools" },
      { key: "sidecar", label: "Sidecars", ms: 620, tone: "sidecar" },
      { key: "wait", label: "Approval wait", ms: 10_000, tone: "wait" },
    ],
  },
  total: {
    scope: "total",
    wallDurationMs: 18_000,
    activeDurationMs: 8000,
    waitTimeMs: 10_000,
    modelTimeMs: 2220,
    toolTimeMs: 3150,
    toolWallTimeMs: 3150,
    hookAndJudgeTimeMs: 0,
    sidecarTimeMs: 620,
    spanCount: SAMPLE_SPANS.length,
    retryCount: 1,
    errorCount: 1,
    tokens: {
      input: 4120,
      output: 362,
      cacheRead: 3000,
      cacheWrite: 0,
      reasoning: 0,
      total: 4482,
    },
    cacheHitRate: 0.728,
    avgTtftMs: 320,
    segments: [
      { key: "model", label: "Model", ms: 2220, tone: "model" },
      { key: "tools", label: "Tools", ms: 3150, tone: "tools" },
      { key: "sidecar", label: "Sidecars", ms: 620, tone: "sidecar" },
      { key: "wait", label: "Approval wait", ms: 10_000, tone: "wait" },
    ],
  },
  sidecars: [
    {
      kind: "sidecar.title",
      count: 1,
      durationMs: 620,
      totalTokens: 132,
      errorCount: 0,
    },
  ],
  subagents: [],
  byActionCategory: [
    {
      category: "shell",
      count: 1,
      durationMs: 13_200,
      errorCount: 0,
      outputBytes: 18_432,
    },
  ],
  slowestTools: [
    {
      spanId: "sp-tool-bash",
      sessionId: "sess-1",
      turnId: "turn-1",
      kind: "tool",
      name: "bash",
      status: "done",
      durationMs: 13_200,
      totalTokens: 0,
      outputBytes: 18_432,
      summary: "vp test run",
    },
  ],
  largestOutputs: [
    {
      spanId: "sp-exec",
      sessionId: "sess-1",
      turnId: "turn-1",
      kind: "tool.exec",
      name: "bash",
      status: "done",
      durationMs: 3150,
      totalTokens: 0,
      outputBytes: 18_432,
    },
  ],
  expensiveTurns: [],
  recentErrors: [],
  activeSpans: [],
};

const SAMPLE_DETAIL: TraceSpanDetail = {
  span: SAMPLE_SPANS[4]!,
  toolInput: { command: "vp test run" },
  toolOutput: "All tests passed.",
  toolOutputBytes: 18_432,
  toolOutputTruncated: true,
};

describe("Trace View tree, panel tab, and workbench rendering", () => {
  beforeAll(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    if (!("ResizeObserver" in globalThis)) {
      Object.defineProperty(globalThis, "ResizeObserver", {
        configurable: true,
        value: class ResizeObserver {
          disconnect = (): undefined => undefined;
          observe = (): undefined => undefined;
          unobserve = (): undefined => undefined;
        },
      });
    }
  });

  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
  });

  test("builds parent-child span forest, counts filter pills, filters, and resolves focus targets", () => {
    const { axisDurationMs, roots } = buildSpanForest(SAMPLE_SPANS);
    const counts = computeFilterCounts(roots);
    const onlyErrors = querySpanForest(roots, "errors", "", "timeline");

    expect({
      axisDurationMs,
      rootIds: roots.map((r) => r.id),
      counts,
      errorRootCount: onlyErrors.length,
      focusByTurn: resolveFocusSpanId(roots, { focusTurnId: "turn-1" }),
      focusBySpan: resolveFocusSpanId(roots, { focusSpanId: "sp-exec" }),
    }).toStrictEqual({
      axisDurationMs: 18_000,
      rootIds: ["sp-run", "sp-sidecar"],
      counts: {
        all: 8,
        llm: 2,
        tools: 3,
        subagents: 0,
        jobs: 0,
        sidecars: 1,
        errors: 1,
      },
      errorRootCount: 1,
      focusByTurn: "sp-turn-1",
      focusBySpan: "sp-exec",
    });
  });

  test("formats durations and byte counts cleanly", () => {
    expect({
      ms: formatDuration(42),
      sec: formatDuration(1420),
      min: formatDuration(125_000),
      bytes: formatBytes(512),
      kb: formatBytes(18_432),
    }).toStrictEqual({
      ms: "42ms",
      sec: "1.4s",
      min: "2m 5s",
      bytes: "512 B",
      kb: "18 KB",
    });
  });

  test("renders Workbench TraceView with Self/Total ledger, Waterfall rows, and QuickFacts", () => {
    const html = renderToStaticMarkup(
      createElement(TraceWorkbench, {
        overview: SAMPLE_OVERVIEW,
        selectedDetail: SAMPLE_DETAIL,
        spans: SAMPLE_SPANS,
      })
    );

    expect(html).toContain('data-part="trace-view"');
    expect(html).toContain("8.0s");
    expect(html).toContain("10.0s");
    expect(html).toContain("vp test run");
    expect(html).toContain("8 spans");
  });

  test("renders TurnUsagePanel with AI active vs approval wait split and View in Trace jump", () => {
    const turn: AgentAssistantTurn<AgentToolSet> = {
      id: "turn-1",
      type: "assistant",
      createdAt: BASE_TIME,
      completedAt: BASE_TIME + 18_000,
      status: "done",
      content: [],
      usage: {
        inputTokens: 4000,
        outputTokens: 350,
        totalTokens: 4350,
        inputTokenDetails: {
          noCacheTokens: 1000,
          cacheReadTokens: 3000,
          cacheWriteTokens: 0,
        },
        outputTokenDetails: { textTokens: 350, reasoningTokens: 0 },
      },
      performance: {
        durationMs: 18_000,
        activeDurationMs: 8000,
        waitTimeMs: 10_000,
        modelTimeMs: 2220,
        toolTimeMs: 3150,
        stepCount: 2,
        model: "claude-sonnet",
      },
    };

    const html = renderToStaticMarkup(
      createElement(TurnUsagePanel, {
        onViewTrace: () => undefined,
        turn,
      })
    );

    expect(html).toContain("AI active");
    expect(html).toContain("Approval wait");
    expect(html).toContain("View in Trace");
  });

  test("reuses one Trace tab on openTrace and exposes Trace on the New Tab page", () => {
    const opened = panelReducer(initialPanelState("new"), {
      id: "trace-1",
      trace: { focusTurnId: "turn-1" },
      type: "openTrace",
    });
    const refocused = panelReducer(opened, {
      id: "trace-2",
      trace: { focusSpanId: "sp-exec" },
      type: "openTrace",
    });
    const cleared = panelReducer(refocused, {
      id: "trace-1",
      type: "clearTraceFocus",
    });

    expect({
      pickableHasTrace: PICKABLE_VIEWS.includes("trace"),
      tabCountAfterRefocus: refocused.tabs.length,
      refocusedTab: refocused.tabs[0],
      clearedTab: cleared.tabs[0],
      label: describeTab(refocused.tabs[0]!, i18n.t).label,
    }).toStrictEqual({
      pickableHasTrace: true,
      tabCountAfterRefocus: 1,
      refocusedTab: {
        id: "trace-1",
        trace: { focusSpanId: "sp-exec" },
        view: "trace",
      },
      clearedTab: {
        id: "trace-1",
        trace: {},
        view: "trace",
      },
      label: "Trace",
    });
  });

  test("filters by kind and search, sorts by duration and size, and roots orphan spans", () => {
    const withSubagent = [
      ...SAMPLE_SPANS,
      spanFixture({
        spanId: "sp-sub",
        kind: "activity.subagent",
        name: "explore",
        durationMs: 2000,
        eventSeq: 9,
      }),
      spanFixture({
        spanId: "sp-sub-llm",
        parentSpanId: "sp-sub",
        kind: "llm",
        name: "child model",
        durationMs: 1800,
        eventSeq: 10,
      }),
      spanFixture({
        spanId: "sp-orphan",
        parentSpanId: "missing-parent",
        kind: "activity.job",
        name: "bg",
        durationMs: 900,
        eventSeq: 11,
      }),
    ];
    const { roots } = buildSpanForest(withSubagent);

    const sortedRoots = buildSpanForest([
      spanFixture({
        spanId: "short-big",
        kind: "tool",
        name: "short-big",
        durationMs: 100,
        outputBytes: 9000,
        eventSeq: 1,
      }),
      spanFixture({
        spanId: "long-small",
        kind: "tool",
        name: "long-small",
        durationMs: 900,
        outputBytes: 10,
        eventSeq: 2,
      }),
    ]).roots;

    expect({
      counts: computeFilterCounts(roots),
      orphanIsRoot: roots.some((node) => node.id === "sp-orphan"),
      searched503: flatIds(querySpanForest(roots, "all", "503", "timeline")),
      toolsOnly: flatIds(querySpanForest(roots, "tools", "", "timeline")),
      subagents: flatIds(querySpanForest(roots, "subagents", "", "timeline")),
      errors: flatIds(querySpanForest(roots, "errors", "", "timeline")),
      byDuration: flatIds(querySpanForest(sortedRoots, "all", "", "duration")),
      bySize: flatIds(querySpanForest(sortedRoots, "all", "", "size")),
    }).toStrictEqual({
      counts: {
        all: 11,
        llm: 3,
        tools: 3,
        subagents: 2,
        jobs: 1,
        sidecars: 1,
        errors: 1,
      },
      orphanIsRoot: true,
      searched503: ["sp-run", "sp-turn-1", "sp-retry"],
      toolsOnly: [
        "sp-run",
        "sp-turn-1",
        "sp-llm-1",
        "sp-tool-bash",
        "sp-wait",
        "sp-exec",
      ],
      subagents: ["sp-sub", "sp-sub-llm"],
      errors: ["sp-run", "sp-turn-1", "sp-retry"],
      byDuration: ["long-small", "short-big"],
      bySize: ["short-big", "long-small"],
    });
  });

  test("focusTurnId selects its turn span, opens the inspector, and consumes the focus once", () => {
    const onFocusConsumed = vi.fn<() => void>();
    const onSelectedSpanChange =
      vi.fn<(span: TraceSpanRecord | null) => void>();

    const container = mountWorkbench({
      focusTurnId: "turn-1",
      onFocusConsumed,
      onSelectedSpanChange,
      selectedDetail: SAMPLE_DETAIL,
    });

    expect({
      focusConsumed: onFocusConsumed.mock.calls.length,
      selectedSpanId: onSelectedSpanChange.mock.calls.at(-1)?.[0]?.spanId,
      showsTurnInspector: container.textContent.includes("Turn"),
      hasCloseControl:
        container.querySelector('[aria-label="Close span detail"]') !== null,
      showsTimingFacts: container.textContent.includes("Duration"),
    }).toStrictEqual({
      focusConsumed: 1,
      selectedSpanId: "sp-turn-1",
      showsTurnInspector: true,
      hasCloseControl: true,
      showsTimingFacts: true,
    });
  });

  test("focusSpanId opens prompt sections for an LLM span", () => {
    const llmSpan = SAMPLE_SPANS[3]!;
    const detail: TraceSpanDetail = {
      span: llmSpan,
      request: {
        model: "claude-sonnet",
        providerId: "anthropic",
        approvalPolicy: "edit",
        promptBytes: 4200,
        toolsBytes: 1200,
        summary: { messageCount: 2, sectionCount: 2, toolCount: 2 },
        promptSections: [
          {
            id: "core-instructions",
            priority: 10,
            bytes: 100,
            content: "Core prompt body",
          },
          {
            id: "trace-tools:guidance",
            priority: 50,
            bytes: 80,
            content: "Trace guidance body",
          },
        ],
        toolNames: ["bash", "trace-overview"],
      },
    };
    const onSelectedSpanChange =
      vi.fn<(span: TraceSpanRecord | null) => void>();

    const container = mountWorkbench({
      focusSpanId: "sp-llm-1",
      onSelectedSpanChange,
      selectedDetail: detail,
    });
    const prompt = container.querySelector<HTMLElement>(
      'section[aria-label="Prompt"]'
    );
    const sectionTriggers = prompt?.querySelectorAll<HTMLElement>(
      '[data-slot="collapsible-trigger"]'
    );
    const bodyVisibleBeforeExpand =
      container.textContent.includes("Core prompt body");

    act(() => {
      sectionTriggers?.[0]?.click();
    });

    expect({
      selectedSpanId: onSelectedSpanChange.mock.calls.at(-1)?.[0]?.spanId,
      promptSections: sectionTriggers?.length ?? 0,
      hasSectionId: container.textContent.includes("core-instructions"),
      bodyVisibleBeforeExpand,
      hasSectionBody: container.textContent.includes("Core prompt body"),
      hasToolCount: container.textContent.includes("2 tools"),
      hasPromptLabel: container.textContent.includes("Prompt"),
    }).toStrictEqual({
      selectedSpanId: "sp-llm-1",
      promptSections: 2,
      hasSectionId: true,
      bodyVisibleBeforeExpand: false,
      hasSectionBody: true,
      hasToolCount: true,
      hasPromptLabel: true,
    });
  });

  test("llm.retry opens the Retries tab with attempt, delay, and error", () => {
    const retrySpan = SAMPLE_SPANS[2]!;
    const container = mountWorkbench({
      focusSpanId: "sp-retry",
      selectedDetail: { span: retrySpan },
    });

    expect({
      showsError: container.textContent.includes("503 Service Unavailable"),
      showsAttempt: container.textContent.includes("#1"),
      showsDelay: container.textContent.includes("500ms"),
    }).toStrictEqual({
      showsError: true,
      showsAttempt: true,
      showsDelay: true,
    });
  });

  test("searches spans, shows the filtered empty state, clears filters, and switches scope", () => {
    const overview: TraceOverview = {
      ...SAMPLE_OVERVIEW,
      total: {
        ...SAMPLE_OVERVIEW.total,
        activeDurationMs: 12_000,
        waitTimeMs: 6000,
        wallDurationMs: 18_000,
      },
    };
    const container = mountWorkbench({ overview });
    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Search spans"]'
    );
    if (input === null) {
      throw new Error("The search input is not rendered");
    }
    const selfButton = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent.trim() === "Self");
    if (selfButton === undefined) {
      throw new Error("The Self scope control is not rendered");
    }

    const totalBeforeSelf = container.textContent.includes("12.0s");
    act(() => {
      selfButton.click();
    });
    const selfAfterClick = container.textContent.includes("8.0s");

    act(() => {
      Reflect.set(HTMLInputElement.prototype, "value", "no-such-span", input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const filteredEmptyShown =
      container.textContent.includes("No matching spans");

    const clearButton = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent.trim() === "Clear filters");
    if (clearButton === undefined) {
      throw new Error("The clear filters control is not rendered");
    }
    act(() => {
      clearButton.click();
    });

    expect({
      totalBeforeSelf,
      selfAfterClick,
      filteredEmptyShown,
      filteredEmptyCleared:
        !container.textContent.includes("No matching spans"),
      spansShownAgain: container.textContent.includes("vp test run"),
    }).toStrictEqual({
      totalBeforeSelf: true,
      selfAfterClick: true,
      filteredEmptyShown: true,
      filteredEmptyCleared: true,
      spansShownAgain: true,
    });
  });
});
