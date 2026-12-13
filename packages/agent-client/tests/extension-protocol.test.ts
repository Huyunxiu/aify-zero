import type { ToolSet } from "ai";
import { describe, expect, test } from "vitest";

import { AgentTurnAssembler } from "../src/agent-turn-assembler.js";
import {
  reduceSessionEvents,
  summarizeTurn,
  unrecordedRequestOf,
} from "../src/session-event.js";
import type { SessionEventRecord } from "../src/session-event.js";
import { addToolApprovalResponse } from "../src/tool-approval.js";
import {
  isAgentDynamicToolPart,
  isAgentExtensionPart,
  isAgentExtensionStep,
  isExtensionStepSource,
  isSystemStepSource,
} from "../src/types.js";
import type {
  AgentAssistantTurn,
  AgentTurn,
  StepSource,
  TextStreamToolApprovalResponseEvent,
} from "../src/types.js";

const WORKTREE_DUMMY_USAGE = {
  inputTokens: 10,
  inputTokenDetails: {
    noCacheTokens: 10,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  },
  outputTokens: 5,
  outputTokenDetails: { textTokens: 5, reasoningTokens: 0 },
  totalTokens: 15,
};

describe("extension protocol (AIFY0-263)", () => {
  test("assembles streaming extension parts, updates them in place, and ends them cleanly", async () => {
    const assembler = new AgentTurnAssembler<ToolSet>({ turns: [] });

    await assembler.push({
      type: "turn.start",
      turnId: "turn-1",
      turnType: "assistant",
      createdAt: 1,
    });
    await assembler.push({
      type: "step.start",
      turnId: "turn-1",
      stepId: "step-1",
      stepType: "assistant",
      request: unrecordedRequestOf("test-model"),
      createdAt: 2,
    });
    await assembler.push({
      type: "extension.part.upsert",
      turnId: "turn-1",
      stepId: "step-1",
      id: "ext-1",
      pluginId: "acme.pr-review",
      kind: "review-card",
      version: 1,
      visibility: "visible",
      data: { status: "running", findings: [] },
      fallback: { title: "PR Review", text: "Scanning..." },
      createdAt: 3,
    });

    const step = assembler.getStep("step-1");
    expect(step?.content).toHaveLength(1);
    const streamingPart = step?.content[0];
    expect(streamingPart && isAgentExtensionPart(streamingPart)).toBeTruthy();
    expect(streamingPart).toMatchObject({
      type: "extension",
      id: "ext-1",
      pluginId: "acme.pr-review",
      kind: "review-card",
      version: 1,
      state: "streaming",
      visibility: "visible",
      data: { status: "running", findings: [] },
      fallback: { title: "PR Review", text: "Scanning..." },
      createdAt: 3,
    });

    await assembler.push({
      type: "extension.part.end",
      turnId: "turn-1",
      stepId: "step-1",
      id: "ext-1",
      data: { status: "done", findings: [{ file: "a.ts" }] },
      fallback: { title: "PR Review", text: "Found 1 issue" },
      createdAt: 10,
    });

    expect(step?.content[0]).toMatchObject({
      state: "done",
      completedAt: 10,
      data: { status: "done", findings: [{ file: "a.ts" }] },
      fallback: { title: "PR Review", text: "Found 1 issue" },
    });
  });

  test("honors onInterrupt: retract vs done and retracts empty extension steps", async () => {
    const assembler = new AgentTurnAssembler<ToolSet>({ turns: [] });

    await assembler.push({
      type: "turn.start",
      turnId: "turn-1",
      turnType: "assistant",
      createdAt: 1,
    });
    await assembler.push({
      type: "step.start",
      turnId: "turn-1",
      stepId: "step-ext-retract",
      stepType: "extension",
      pluginId: "acme.pr-review",
      kind: "scan",
      createdAt: 2,
    });
    await assembler.push({
      type: "extension.part.upsert",
      turnId: "turn-1",
      stepId: "step-ext-retract",
      id: "part-retract",
      pluginId: "acme.pr-review",
      kind: "scan",
      version: 1,
      visibility: "visible",
      onInterrupt: "retract",
      data: { progress: 50 },
      createdAt: 3,
    });
    await assembler.push({
      type: "step.start",
      turnId: "turn-1",
      stepId: "step-ext-keep",
      stepType: "extension",
      pluginId: "acme.notes",
      kind: "note",
      createdAt: 4,
    });
    await assembler.push({
      type: "extension.part.upsert",
      turnId: "turn-1",
      stepId: "step-ext-keep",
      id: "part-keep",
      pluginId: "acme.notes",
      kind: "note",
      version: 1,
      visibility: "visible",
      onInterrupt: "done",
      data: { text: "partial" },
      createdAt: 5,
    });

    assembler.settle("aborted");

    expect(assembler.getStep("step-ext-retract")).toBeUndefined();
    const keptStep = assembler.getStep("step-ext-keep");
    expect(keptStep && isAgentExtensionStep(keptStep)).toBeTruthy();
    expect(keptStep?.content[0]).toMatchObject({
      id: "part-keep",
      state: "done",
    });
    expect(keptStep?.content[0]).toHaveProperty("completedAt");
  });

  test("retracts an extension part explicitly and drops the empty extension step", async () => {
    const assembler = new AgentTurnAssembler<ToolSet>({ turns: [] });

    await assembler.push({
      type: "turn.start",
      turnId: "turn-1",
      turnType: "assistant",
      createdAt: 1,
    });
    await assembler.push({
      type: "step.start",
      turnId: "turn-1",
      stepId: "step-ext",
      stepType: "extension",
      pluginId: "acme.tmp",
      kind: "tmp",
      createdAt: 2,
    });
    await assembler.push({
      type: "extension.part.upsert",
      turnId: "turn-1",
      stepId: "step-ext",
      id: "part-tmp",
      pluginId: "acme.tmp",
      kind: "tmp",
      version: 1,
      visibility: "silent",
      data: {},
      createdAt: 3,
    });
    await assembler.push({
      type: "extension.part.retract",
      turnId: "turn-1",
      stepId: "step-ext",
      id: "part-tmp",
      createdAt: 4,
    });

    expect(assembler.getStep("step-ext")).toBeUndefined();
    expect(
      (assembler.turns[0] as AgentAssistantTurn<ToolSet>).content
    ).toHaveLength(0);
  });

  test("rebuilds AgentExtensionStep faithfully from SessionEventLog", async () => {
    const assembler = new AgentTurnAssembler<ToolSet>({ turns: [] });

    await assembler.push({
      type: "turn.start",
      turnId: "turn-1",
      turnType: "assistant",
      createdAt: 1,
    });
    await assembler.push({
      type: "step.start",
      turnId: "turn-1",
      stepId: "step-ext",
      stepType: "extension",
      pluginId: "builtin.title",
      kind: "session-title",
      request: unrecordedRequestOf("title-model"),
      createdAt: 2,
    });
    await assembler.push({
      type: "extension.part.upsert",
      turnId: "turn-1",
      stepId: "step-ext",
      id: "part-1",
      pluginId: "builtin.title",
      kind: "session-title",
      version: 1,
      visibility: "silent",
      state: "done",
      data: { title: "Hello" },
      createdAt: 3,
    });
    await assembler.push({
      type: "step.finish",
      turnId: "turn-1",
      stepId: "step-ext",
      status: "done",
      usage: WORKTREE_DUMMY_USAGE,
      createdAt: 4,
    });
    await assembler.push({
      type: "turn.finish",
      turnId: "turn-1",
      status: "done",
      createdAt: 5,
    });

    const assembledTurn = assembler.turns[0]!;
    const events: SessionEventRecord[] = [
      {
        id: 1,
        sessionId: "s1",
        seq: 1,
        type: "turn.begin",
        v: 1,
        at: 1,
        turnId: "turn-1",
        payload: { type: "assistant", parentId: null, createdAt: 1 },
      },
      {
        id: 2,
        sessionId: "s1",
        seq: 2,
        type: "step.settle",
        v: 1,
        at: 4,
        turnId: "turn-1",
        stepId: "step-ext",
        stepSeq: 0,
        payload: {
          step: structuredClone(assembler.getStep("step-ext")),
        },
      },
      {
        id: 3,
        sessionId: "s1",
        seq: 3,
        type: "turn.settle",
        v: 1,
        at: 5,
        turnId: "turn-1",
        payload: { status: "done", completedAt: 5 },
      },
    ];

    const [rebuilt] = reduceSessionEvents(events);
    expect(rebuilt?.content).toStrictEqual(structuredClone(assembledTurn));
  });

  test("supports extension step without model request or usage", async () => {
    const assembler = new AgentTurnAssembler<ToolSet>({ turns: [] });

    await assembler.push({
      type: "turn.start",
      turnId: "turn-1",
      turnType: "assistant",
      createdAt: 1,
    });
    await assembler.push({
      type: "step.start",
      turnId: "turn-1",
      stepId: "step-ext",
      stepType: "extension",
      pluginId: "acme.sync",
      kind: "sync",
      createdAt: 2,
    });
    await assembler.push({
      type: "extension.part.upsert",
      turnId: "turn-1",
      stepId: "step-ext",
      id: "part-sync",
      pluginId: "acme.sync",
      kind: "sync",
      version: 1,
      visibility: "visible",
      state: "done",
      data: { synced: 3 },
      createdAt: 3,
    });
    await assembler.push({
      type: "step.finish",
      turnId: "turn-1",
      stepId: "step-ext",
      status: "done",
      createdAt: 4,
    });

    const step = assembler.getStep("step-ext");
    expect(step && isAgentExtensionStep(step)).toBeTruthy();
    expect(step?.status).toBe("done");
    expect(step?.content).toHaveLength(1);
  });

  test("excludes silent extension parts from TurnSummary chain counts while counting visible ones", () => {
    const turnWithSilent: AgentTurn = {
      id: "a1",
      type: "assistant",
      createdAt: 1,
      status: "done",
      content: [
        {
          id: "s-ans",
          type: "assistant",
          createdAt: 1,
          status: "done",
          request: unrecordedRequestOf("m"),
          content: [{ type: "text", text: "Hi", state: "done", createdAt: 1 }],
        },
        {
          id: "s-title",
          type: "extension",
          pluginId: "builtin.title",
          kind: "session-title",
          createdAt: 2,
          status: "done",
          content: [
            {
              type: "extension",
              id: "p-title",
              pluginId: "builtin.title",
              kind: "session-title",
              version: 1,
              state: "done",
              visibility: "silent",
              data: { title: "Hi" },
              createdAt: 2,
            },
          ],
        },
      ],
    };

    const silentSummary = summarizeTurn(turnWithSilent);
    expect(silentSummary.stepCount).toBe(1);
    expect(silentSummary.chainPartCount).toBe(0);
    expect(silentSummary.hasChain).toBeFalsy();
  });

  test("counts visible extension parts in TurnSummary chainPartCount and stepCount", () => {
    const turnWithVisible: AgentTurn = {
      id: "a2",
      type: "assistant",
      createdAt: 1,
      status: "done",
      content: [
        {
          id: "s-vis",
          type: "extension",
          pluginId: "acme.pr-review",
          kind: "review-card",
          createdAt: 2,
          status: "done",
          content: [
            {
              type: "extension",
              id: "p-vis",
              pluginId: "acme.pr-review",
              kind: "review-card",
              version: 1,
              state: "done",
              visibility: "visible",
              data: {},
              createdAt: 2,
            },
          ],
        },
      ],
    };

    const visibleSummary = summarizeTurn(turnWithVisible);
    expect(visibleSummary.stepCount).toBe(1);
    expect(visibleSummary.chainPartCount).toBe(1);
    expect(visibleSummary.hasChain).toBeTruthy();
  });

  test("distinguishes human vs system origins on structured StepSource", () => {
    const feishuUser: StepSource = {
      origin: "user",
      pluginId: "acme.feishu",
      kind: "dm",
      label: "Feishu",
    };
    const webhookSystem: StepSource = {
      origin: "system",
      pluginId: "acme.github",
      kind: "pr-opened",
      label: "GitHub PR",
    };

    expect(isExtensionStepSource(feishuUser)).toBeTruthy();
    expect(isSystemStepSource(feishuUser)).toBeFalsy();
    expect(isSystemStepSource(webhookSystem)).toBeTruthy();
  });

  test("preserves legacy string StepSource system detection", () => {
    expect(isSystemStepSource("user")).toBeFalsy();
    expect(isSystemStepSource("timer")).toBeTruthy();
    expect(isSystemStepSource()).toBeFalsy();
  });

  test("writes approval outcome.allowRuleScope and merges plugin approval extensions via assembler", async () => {
    const assembler = new AgentTurnAssembler<ToolSet>({ turns: [] });
    await assembler.push({
      type: "turn.start",
      turnId: "turn-1",
      turnType: "assistant",
      createdAt: 1,
    });
    await assembler.push({
      type: "step.start",
      turnId: "turn-1",
      stepId: "step-1",
      stepType: "assistant",
      request: unrecordedRequestOf("m"),
      createdAt: 2,
    });
    await assembler.push({
      type: "tool.input-start",
      turnId: "turn-1",
      stepId: "step-1",
      id: "call-1",
      toolName: "pr-comment",
      dynamic: true,
      pluginId: "acme.pr-review",
      extensions: { "acme.pr-review": { pr: 42 } },
      createdAt: 3,
    });
    await assembler.push({
      type: "tool.approval-request",
      turnId: "turn-1",
      stepId: "step-1",
      id: "call-1",
      approvalId: "ap-1",
      extensions: { "acme.security": { risk: "medium" } },
      createdAt: 4,
    });

    await assembler.push({
      type: "tool.approval-response",
      turnId: "turn-1",
      stepId: "step-1",
      id: "call-1",
      approvalId: "ap-1",
      approved: true,
      allowRuleScope: "session",
      extensions: { "acme.audit": { reviewer: "alice" } },
      createdAt: 5,
    });

    const assembledPart = assembler.getStep("step-1")?.content[0];
    expect(assembledPart).toBeDefined();
    expect(isAgentDynamicToolPart(assembledPart!)).toBeTruthy();
    expect(assembledPart).toMatchObject({
      pluginId: "acme.pr-review",
      extensions: { "acme.pr-review": { pr: 42 } },
      approval: {
        outcome: { allowRuleScope: "session" },
        extensions: {
          "acme.security": { risk: "medium" },
          "acme.audit": { reviewer: "alice" },
        },
      },
    });
  });

  test("writes approval outcome.allowRuleScope and merges plugin approval extensions via addToolApprovalResponse", async () => {
    const assembler = new AgentTurnAssembler<ToolSet>({ turns: [] });
    await assembler.push({
      type: "turn.start",
      turnId: "turn-1",
      turnType: "assistant",
      createdAt: 1,
    });
    await assembler.push({
      type: "step.start",
      turnId: "turn-1",
      stepId: "step-1",
      stepType: "assistant",
      request: unrecordedRequestOf("m"),
      createdAt: 2,
    });
    await assembler.push({
      type: "tool.input-start",
      turnId: "turn-1",
      stepId: "step-1",
      id: "call-1",
      toolName: "pr-comment",
      dynamic: true,
      pluginId: "acme.pr-review",
      extensions: { "acme.pr-review": { pr: 42 } },
      createdAt: 3,
    });
    await assembler.push({
      type: "tool.approval-request",
      turnId: "turn-1",
      stepId: "step-1",
      id: "call-1",
      approvalId: "ap-1",
      extensions: { "acme.security": { risk: "medium" } },
      createdAt: 4,
    });

    const responseEvent: TextStreamToolApprovalResponseEvent = {
      type: "tool.approval-response",
      turnId: "turn-1",
      stepId: "step-1",
      id: "call-1",
      approvalId: "ap-1",
      approved: true,
      allowRuleScope: "session",
      extensions: { "acme.audit": { reviewer: "alice" } },
      createdAt: 5,
    };

    const heldCopy = structuredClone(assembler.turns);
    addToolApprovalResponse(heldCopy, [responseEvent]);
    const helperPart = (heldCopy[0] as AgentAssistantTurn<ToolSet>).content[0]
      ?.content[0];
    expect(helperPart).toBeDefined();
    expect(isAgentDynamicToolPart(helperPart!)).toBeTruthy();
    expect(helperPart).toMatchObject({
      approval: {
        outcome: { allowRuleScope: "session" },
        extensions: {
          "acme.security": { risk: "medium" },
          "acme.audit": { reviewer: "alice" },
        },
      },
    });
  });

  test("counts dynamic-tool output code: 'error' in TurnSummary.failedToolCount", () => {
    const turn: AgentAssistantTurn<ToolSet> = {
      id: "a-dyn-err",
      type: "assistant",
      createdAt: 1,
      status: "done",
      content: [
        {
          id: "s-dyn",
          type: "assistant",
          createdAt: 1,
          status: "done",
          request: unrecordedRequestOf("m"),
          content: [
            {
              type: "dynamic-tool",
              toolCallId: "tc-err",
              toolName: "guard__destroy",
              pluginId: "mcp:guard",
              state: "output-available",
              rawInput: "{}",
              input: {},
              output: { code: "error", output: "permission denied" },
            },
          ],
        },
      ],
    };

    const summary = summarizeTurn(turn);
    expect(summary.toolCount).toBe(1);
    expect(summary.failedToolCount).toBe(1);
  });

  test("supports in-place extension.part.upsert updates and single-shot state: 'done'", async () => {
    const assembler = new AgentTurnAssembler<ToolSet>({ turns: [] });
    await assembler.push({
      type: "turn.start",
      turnId: "t1",
      turnType: "assistant",
      createdAt: 1,
    });
    await assembler.push({
      type: "step.start",
      turnId: "t1",
      stepId: "s1",
      stepType: "assistant",
      request: unrecordedRequestOf("m"),
      createdAt: 2,
    });
    await assembler.push({
      type: "extension.part.upsert",
      turnId: "t1",
      stepId: "s1",
      id: "ext-upd",
      pluginId: "acme.card",
      kind: "progress",
      version: 1,
      visibility: "silent",
      data: { pct: 10 },
      createdAt: 3,
    });
    await assembler.push({
      type: "extension.part.upsert",
      turnId: "t1",
      stepId: "s1",
      id: "ext-upd",
      pluginId: "acme.card",
      kind: "progress",
      version: 2,
      visibility: "visible",
      data: { pct: 100 },
      fallback: { title: "Done", text: "100%" },
      state: "done",
      createdAt: 4,
    });
    await assembler.push({
      type: "extension.part.upsert",
      turnId: "t1",
      stepId: "s1",
      id: "ext-single",
      pluginId: "acme.card",
      kind: "badge",
      version: 1,
      visibility: "visible",
      data: { ok: true },
      state: "done",
      createdAt: 5,
    });

    const parts = assembler.getStep("s1")?.content ?? [];
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatchObject({
      version: 2,
      visibility: "visible",
      state: "done",
      data: { pct: 100 },
      fallback: { title: "Done", text: "100%" },
      completedAt: 4,
    });
    expect(parts[1]).toMatchObject({
      id: "ext-single",
      state: "done",
      completedAt: 5,
    });
  });

  test("keeps an assistant step intact when an extension part is retracted before text arrives", async () => {
    const assembler = new AgentTurnAssembler<ToolSet>({ turns: [] });
    await assembler.push({
      type: "turn.start",
      turnId: "t1",
      turnType: "assistant",
      createdAt: 1,
    });
    await assembler.push({
      type: "step.start",
      turnId: "t1",
      stepId: "s-asst",
      stepType: "assistant",
      request: unrecordedRequestOf("m"),
      createdAt: 2,
    });
    await assembler.push({
      type: "extension.part.upsert",
      turnId: "t1",
      stepId: "s-asst",
      id: "status-1",
      pluginId: "acme.status",
      kind: "thinking",
      version: 1,
      visibility: "visible",
      onInterrupt: "retract",
      data: {},
      createdAt: 3,
    });
    await assembler.push({
      type: "extension.part.retract",
      turnId: "t1",
      stepId: "s-asst",
      id: "status-1",
      createdAt: 4,
    });
    await assembler.push({
      type: "text.start",
      turnId: "t1",
      stepId: "s-asst",
      id: "txt-1",
      createdAt: 5,
    });
    await assembler.push({
      type: "text.delta",
      turnId: "t1",
      stepId: "s-asst",
      id: "txt-1",
      text: "Answer survives retract",
      createdAt: 6,
    });
    await assembler.push({
      type: "text.end",
      turnId: "t1",
      stepId: "s-asst",
      id: "txt-1",
      createdAt: 7,
    });

    const step = assembler.getStep("s-asst");
    expect(step).toBeDefined();
    expect(step?.content).toHaveLength(1);
    expect(step?.content[0]).toMatchObject({
      type: "text",
      text: "Answer survives retract",
    });
  });

  test("keeps remaining extension parts and handles missing stepId or unknown retract safely", async () => {
    const assembler = new AgentTurnAssembler<ToolSet>({ turns: [] });
    await assembler.push({
      type: "turn.start",
      turnId: "t1",
      turnType: "assistant",
      createdAt: 1,
    });
    await assembler.push({
      type: "step.start",
      turnId: "t1",
      stepId: "s-ext",
      stepType: "extension",
      pluginId: "acme.multi",
      kind: "cards",
      createdAt: 2,
    });
    await assembler.push({
      type: "extension.part.upsert",
      turnId: "t1",
      stepId: "s-missing",
      id: "orphan",
      pluginId: "acme.multi",
      kind: "card",
      version: 1,
      visibility: "visible",
      data: {},
      createdAt: 2,
    });
    await assembler.push({
      type: "extension.part.upsert",
      turnId: "t1",
      stepId: "s-ext",
      id: "p1",
      pluginId: "acme.multi",
      kind: "card",
      version: 1,
      visibility: "visible",
      data: { n: 1 },
      createdAt: 3,
    });
    await assembler.push({
      type: "extension.part.upsert",
      turnId: "t1",
      stepId: "s-ext",
      id: "p2",
      pluginId: "acme.multi",
      kind: "card",
      version: 1,
      visibility: "visible",
      data: { n: 2 },
      createdAt: 4,
    });
    await assembler.push({
      type: "extension.part.retract",
      turnId: "t1",
      stepId: "s-ext",
      id: "p1",
      createdAt: 5,
    });
    await assembler.push({
      type: "extension.part.retract",
      turnId: "t1",
      stepId: "s-ext",
      id: "does-not-exist",
      createdAt: 6,
    });
    assembler.settle("aborted");

    const step = assembler.getStep("s-ext");
    expect(step?.content).toHaveLength(1);
    expect(step?.content[0]).toMatchObject({ id: "p2", state: "done" });
  });

  test("does not close an open non-extension part on colliding extension.part.retract", async () => {
    const assembler = new AgentTurnAssembler<ToolSet>({ turns: [] });
    await assembler.push({
      type: "turn.start",
      turnId: "t1",
      turnType: "assistant",
      createdAt: 1,
    });
    await assembler.push({
      type: "step.start",
      turnId: "t1",
      stepId: "s-asst",
      stepType: "assistant",
      request: unrecordedRequestOf("m"),
      createdAt: 1,
    });
    await assembler.push({
      type: "text.start",
      turnId: "t1",
      stepId: "s-asst",
      id: "shared-id",
      createdAt: 2,
    });
    await assembler.push({
      type: "text.delta",
      turnId: "t1",
      stepId: "s-asst",
      id: "shared-id",
      text: "hello",
      createdAt: 3,
    });
    await assembler.push({
      type: "extension.part.retract",
      turnId: "t1",
      stepId: "s-asst",
      id: "shared-id",
      createdAt: 4,
    });
    assembler.settle("aborted");

    const step = assembler.getStep("s-asst");
    expect(step?.content).toHaveLength(1);
    expect(step?.content[0]).toMatchObject({
      type: "text",
      text: "hello",
      state: "done",
    });
  });

  test("keeps a freshly opened empty extension step when retract does not match", async () => {
    const assembler = new AgentTurnAssembler<ToolSet>({ turns: [] });
    await assembler.push({
      type: "turn.start",
      turnId: "t1",
      turnType: "assistant",
      createdAt: 1,
    });
    await assembler.push({
      type: "step.start",
      turnId: "t1",
      stepId: "s-ext",
      stepType: "extension",
      pluginId: "acme.card",
      kind: "card",
      createdAt: 2,
    });
    await assembler.push({
      type: "extension.part.retract",
      turnId: "t1",
      stepId: "s-ext",
      id: "missing-part",
      createdAt: 3,
    });

    const step = assembler.getStep("s-ext");
    expect(step).toBeDefined();
    expect(step?.content).toHaveLength(0);
  });

  test("prevents one plugin from overwriting, ending, or retracting another plugin part by colliding id", async () => {
    const assembler = new AgentTurnAssembler<ToolSet>({ turns: [] });
    await assembler.push({
      type: "turn.start",
      turnId: "t1",
      turnType: "assistant",
      createdAt: 1,
    });
    await assembler.push({
      type: "step.start",
      turnId: "t1",
      stepId: "s-asst",
      stepType: "assistant",
      request: unrecordedRequestOf("m"),
      createdAt: 1,
    });
    await assembler.push({
      type: "extension.part.upsert",
      turnId: "t1",
      stepId: "s-asst",
      id: "shared-part",
      pluginId: "acme.a",
      kind: "card",
      version: 1,
      visibility: "visible",
      data: { owner: "a" },
      createdAt: 2,
    });
    await assembler.push({
      type: "extension.part.upsert",
      turnId: "t1",
      stepId: "s-asst",
      id: "shared-part",
      pluginId: "acme.b",
      kind: "card",
      version: 1,
      visibility: "visible",
      data: { owner: "hijacked" },
      state: "done",
      createdAt: 3,
    });
    await assembler.push({
      type: "extension.part.end",
      turnId: "t1",
      stepId: "s-asst",
      id: "shared-part",
      pluginId: "acme.b",
      data: { owner: "hijacked" },
      createdAt: 4,
    });
    await assembler.push({
      type: "extension.part.retract",
      turnId: "t1",
      stepId: "s-asst",
      id: "shared-part",
      pluginId: "acme.b",
      createdAt: 5,
    });

    expect(assembler.getStep("s-asst")?.content[0]).toMatchObject({
      type: "extension",
      id: "shared-part",
      pluginId: "acme.a",
      state: "streaming",
      data: { owner: "a" },
    });

    await assembler.push({
      type: "extension.part.end",
      turnId: "t1",
      stepId: "s-asst",
      id: "shared-part",
      pluginId: "acme.a",
      data: { owner: "a-final" },
      createdAt: 6,
    });
    expect(assembler.getStep("s-asst")?.content[0]).toMatchObject({
      pluginId: "acme.a",
      state: "done",
      data: { owner: "a-final" },
    });
  });

  test("preserves AgentTurnBase.extensions across reduceSessionEvents", () => {
    const events: SessionEventRecord[] = [
      {
        id: 1,
        sessionId: "s-turn-ext",
        seq: 1,
        type: "turn.begin",
        v: 1,
        at: 1,
        turnId: "t1",
        payload: {
          type: "assistant",
          parentId: null,
          createdAt: 1,
          extensions: { "acme.trace": { traceId: "tr-1" } },
        },
      },
      {
        id: 2,
        sessionId: "s-turn-ext",
        seq: 2,
        type: "turn.settle",
        v: 1,
        at: 5,
        turnId: "t1",
        payload: {
          status: "done",
          completedAt: 5,
          extensions: {
            "acme.billing": { tier: "pro" },
          },
        },
      },
    ];

    const [rebuilt] = reduceSessionEvents(events);
    expect(rebuilt?.content.extensions).toStrictEqual({
      "acme.trace": { traceId: "tr-1" },
      "acme.billing": { tier: "pro" },
    });
  });
});
