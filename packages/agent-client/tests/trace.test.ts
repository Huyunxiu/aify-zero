import { describe, expect, test } from "vitest";

import { unrecordedRequestOf } from "../src/session-event.js";
import {
  ACTION_CATEGORY_BITS,
  actionCategoryOfTool,
  decodeActionMask,
  encodeActionMask,
  encodeFacetMask,
  extractStepIndexEntry,
  formatTraceparent,
  generateSpanId,
  generateTraceId,
  PROMINENT_FACET_MASK,
  resolveViewProjection,
} from "../src/trace.js";
import { turnMetricsOf } from "../src/turn-metrics.js";
import type { AgentAssistantStep, AgentTurn } from "../src/types.js";

describe("trace primitives and step facet extraction", () => {
  test("generates W3C-compliant trace and span ids", () => {
    const traceId = generateTraceId();
    const spanId = generateSpanId();

    expect(traceId).toMatch(/^[0-9a-f]{32}$/u);
    expect(spanId).toMatch(/^[0-9a-f]{16}$/u);
    expect(formatTraceparent(traceId, spanId)).toBe(
      `00-${traceId}-${spanId}-01`
    );
  });

  test("classifies built-in, plugin view, and MCP tools into canonical categories", () => {
    expect({
      edit: actionCategoryOfTool("edit-file"),
      shell: actionCategoryOfTool("powershell"),
      web: actionCategoryOfTool("web-search"),
      mcp: actionCategoryOfTool("linear:create-issue"),
      pluginView: actionCategoryOfTool("custom-canvas", {
        hasPluginView: true,
      }),
    }).toStrictEqual({
      edit: "file_edit",
      shell: "shell",
      web: "web",
      mcp: "mcp",
      pluginView: "artifact",
    });

    const mask = encodeActionMask(["file_edit", "web", "mcp"]);
    expect(decodeActionMask(mask)).toStrictEqual(["file_edit", "web", "mcp"]);
  });

  test("extracts pure objective facets and namespaced tags from a step", () => {
    const step: AgentAssistantStep<any> = {
      id: "step-1",
      type: "assistant",
      createdAt: 1000,
      completedAt: 2400,
      status: "done",
      request: unrecordedRequestOf("claude-sonnet"),
      usage: {
        inputTokens: 1000,
        outputTokens: 200,
        totalTokens: 1200,
        inputTokenDetails: {
          noCacheTokens: 1000,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        outputTokenDetails: { textTokens: 200, reasoningTokens: 0 },
      },
      content: [
        {
          type: "reasoning",
          text: "thinking...",
          state: "done",
          createdAt: 1010,
        },
        {
          type: "tool-edit-file",
          toolCallId: "call-1",
          rawInput: "{}",
          state: "output-available",
          input: { path: "src/app.ts" },
          output: { code: "ok" },
        },
        {
          type: "tool-present-deliverable",
          toolCallId: "call-2",
          rawInput: "{}",
          state: "output-available",
          input: {},
          output: {
            code: "ok",
            metadata: {
              deliverable: {
                deliverableId: "del-1",
                key: "report",
                revisionNumber: 1,
                title: "Report",
                kind: "document",
              },
            },
          },
        },
        {
          type: "dynamic-tool",
          toolName: "web-search",
          toolCallId: "call-3",
          rawInput: "{}",
          state: "output-available",
          input: { query: "otel genai" },
          output: { code: "ok" },
        },
      ],
    };

    const entry = extractStepIndexEntry(step, 2, 19);

    expect({
      stepSeq: entry.stepSeq,
      eventSeq: entry.eventSeq,
      durationMs: entry.durationMs,
      totalTokens: entry.totalTokens,
      hasAssistantText: entry.hasAssistantText,
      facetMask: entry.facetMask,
      actionMask: entry.actionMask,
    }).toStrictEqual({
      stepSeq: 2,
      eventSeq: 19,
      durationMs: 1400,
      totalTokens: 1200,
      hasAssistantText: false,
      facetMask: encodeFacetMask(["reasoning", "tool_call", "deliverable"]),
      actionMask: encodeActionMask(["file_edit", "deliverable", "web"]),
    });
    expect(entry.tags).toStrictEqual(
      expect.arrayContaining([
        "tool:edit-file",
        "tool:web-search",
        "entity:deliverable",
        "cat:file_edit",
        "cat:web",
      ])
    );
  });

  test("extracts plugin view, subagent, denial, and pending approval facets from one step", () => {
    const step: AgentAssistantStep<any> = {
      id: "step-2",
      type: "assistant",
      createdAt: 2000,
      completedAt: 2600,
      status: "wait_review",
      request: unrecordedRequestOf("claude-sonnet"),
      content: [
        {
          type: "text",
          text: '```aify-view\n{"kind":"chart"}\n```',
          state: "done",
          createdAt: 2010,
        },
        {
          type: "dynamic-tool",
          toolName: "create-subagent",
          toolCallId: "call-sub",
          rawInput: "{}",
          state: "output-available",
          input: { subagent_type: "explore" },
          output: { code: "ok", metadata: { sessionId: "sub-1" } },
        },
        {
          type: "dynamic-tool",
          toolName: "linear:create-issue",
          toolCallId: "call-mcp",
          rawInput: "{}",
          state: "output-available",
          input: {},
          output: { code: "error", output: "request failed" },
        },
        {
          type: "dynamic-tool",
          toolName: "custom-canvas",
          toolCallId: "call-wait",
          rawInput: "{}",
          state: "approval-requested",
          input: {},
          approval: { id: "approval-1", createdAt: 2100 },
        },
      ],
    };

    const entry = extractStepIndexEntry(step, 1, 30);

    expect({
      stepSeq: entry.stepSeq,
      eventSeq: entry.eventSeq,
      durationMs: entry.durationMs,
      hasAssistantText: entry.hasAssistantText,
      facetMask: entry.facetMask,
      actionMask: entry.actionMask,
      tags: entry.tags,
    }).toStrictEqual({
      stepSeq: 1,
      eventSeq: 30,
      durationMs: 600,
      hasAssistantText: true,
      facetMask: encodeFacetMask([
        "text",
        "plugin_view",
        "tool_call",
        "subagent",
        "attention",
        "error",
      ]),
      actionMask: encodeActionMask(["subagent", "mcp"]),
      tags: [
        "cat:mcp",
        "cat:subagent",
        "entity:approval",
        "entity:plugin_view",
        "entity:subagent",
        "tool:create-subagent",
        "tool:custom-canvas",
        "tool:linear:create-issue",
      ],
    });
  });

  test("resolves ViewProjection presets and clamps step limits", () => {
    const standard = resolveViewProjection();
    expect(standard).toStrictEqual({
      preset: "standard",
      includeAllVisible: false,
      facetMask: PROMINENT_FACET_MASK,
      actionMask: 0,
      tags: [],
      stepLimitPerTurn: 8,
    });

    const detailed = resolveViewProjection({
      preset: "detailed",
      stepLimitPerTurn: 999,
    });
    expect({
      includeAllVisible: detailed.includeAllVisible,
      stepLimitPerTurn: detailed.stepLimitPerTurn,
    }).toStrictEqual({
      includeAllVisible: true,
      stepLimitPerTurn: 50,
    });

    const custom = resolveViewProjection({
      preset: "concise",
      includeActionCategories: ["file_edit"],
      includeTags: ["tool:web-search", "tool:web-search"],
      includeFacets: ["error"],
    });
    expect({
      facetMask: custom.facetMask,
      actionMask: custom.actionMask,
      tags: custom.tags,
    }).toStrictEqual({
      facetMask: encodeFacetMask([
        "answer",
        "plugin_view",
        "deliverable",
        "subagent",
        "attention",
        "error",
      ]),
      actionMask: ACTION_CATEGORY_BITS.file_edit,
      tags: ["tool:web-search"],
    });
  });

  test("splits human approval waitTimeMs and concurrent toolWallTimeMs in TurnPerformance", () => {
    const turn: AgentTurn = {
      id: "t1",
      type: "assistant",
      createdAt: 1000,
      completedAt: 16_000,
      status: "done",
      content: [
        {
          id: "s0",
          type: "assistant",
          createdAt: 1000,
          completedAt: 16_000,
          status: "done",
          request: unrecordedRequestOf("test-model"),
          usage: {
            inputTokens: 500,
            outputTokens: 100,
            totalTokens: 600,
            inputTokenDetails: {
              noCacheTokens: 500,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
            },
            outputTokenDetails: { textTokens: 100, reasoningTokens: 0 },
          },
          metadata: {
            performance: {
              stepTimeMs: 5000,
              responseTimeMs: 2000,
              timeToFirstOutputMs: 400,
              outputTokensPerSecond: 50,
              effectiveOutputTokensPerSecond: 50,
              inputTokensPerSecond: 250,
              effectiveTotalTokensPerSecond: 120,
              toolExecutionMs: { c1: 1500, c2: 1200 },
            },
          },
          content: [
            {
              type: "tool-bash",
              toolCallId: "c1",
              rawInput: "{}",
              state: "output-available",
              input: { command: "pnpm test" },
              output: { code: "ok" },
              approval: {
                id: "ap-1",
                approved: true,
                createdAt: 3000,
                approvedAt: 13_000,
              },
            },
            {
              type: "text",
              text: "All tests passed.",
              state: "done",
              createdAt: 15_500,
            },
          ],
        },
      ],
    };

    const metrics = turnMetricsOf(turn);
    expect({
      durationMs: metrics.performance?.durationMs,
      waitTimeMs: metrics.performance?.waitTimeMs,
      activeDurationMs: metrics.performance?.activeDurationMs,
      toolTimeMs: metrics.performance?.toolTimeMs,
      toolWallTimeMs: metrics.performance?.toolWallTimeMs,
    }).toStrictEqual({
      durationMs: 15_000,
      waitTimeMs: 10_000,
      activeDurationMs: 5000,
      toolTimeMs: 2700,
      toolWallTimeMs: 1500,
    });
    expect(metrics.performance?.timePerOutputTokenMs).toBeCloseTo(20, 5);
  });
});
