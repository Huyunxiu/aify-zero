import type { TurnSummary } from "@workspace/agent-client";
import { describe, expect, test, vi } from "vitest";

import type {
  CopyDeliverablesForForkInput,
  DeliverableStorePort,
} from "../../src/deliverables";
import type { AgentRunnerStore } from "../../src/runtime";
import { createAgentRunner } from "../../src/runtime";
import type { SessionRecord, TurnSummaryEntry } from "../../src/storage";

function emptySummary(): TurnSummary {
  return {
    stepCount: 0,
    hasChain: false,
    toolCount: 0,
    failedToolCount: 0,
    awaitingApprovalCount: 0,
    changedFiles: [],
    textPartCount: 1,
    chainPartCount: 0,
    subagentStepSeqs: [],
    pendingStepSeqs: [],
    startedSubagentIds: [],
    startedJobIds: [],
  };
}

function makeSession(id: string): SessionRecord {
  return {
    id,
    title: "Source",
    metadata: {},
    botId: "bot-1",
    delegateBotId: null,
    projectId: "proj-1",
    kind: "main",
    activeHeadId: null,
    activeStreamId: null,
    status: "idle",
    forkedFromSessionId: null,
    parentSessionId: null,
    parentToolCallId: null,
    subagentName: null,
    lastPayload: null,
    approvalPolicy: "edit",
    deletedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

describe("AgentRunner.fork deliverable inheritance", () => {
  test("copies pre-fork turn ids up to the selected fork point", async () => {
    const branchTurns: TurnSummaryEntry[] = [
      {
        id: "u1",
        type: "user",
        status: "done",
        parentId: null,
        createdAt: new Date(100),
        summary: emptySummary(),
      },
      {
        id: "a1",
        type: "assistant",
        status: "done",
        parentId: "u1",
        createdAt: new Date(200),
        summary: emptySummary(),
      },
      {
        id: "u2",
        type: "user",
        status: "done",
        parentId: "a1",
        createdAt: new Date(300),
        summary: emptySummary(),
      },
      {
        id: "a2",
        type: "assistant",
        status: "done",
        parentId: "u2",
        createdAt: new Date(400),
        summary: emptySummary(),
      },
    ];

    const copyForFork = vi
      .fn<(input: CopyDeliverablesForForkInput) => Promise<void>>()
      .mockResolvedValue();
    const deliverables: DeliverableStorePort = {
      present: vi.fn<DeliverableStorePort["present"]>(),
      adoptFromSubagent: vi.fn<DeliverableStorePort["adoptFromSubagent"]>(),
      getLatestByKey: vi.fn<DeliverableStorePort["getLatestByKey"]>(),
      listSessionDeliverables:
        vi.fn<DeliverableStorePort["listSessionDeliverables"]>(),
      listSubagentDeliverables:
        vi.fn<DeliverableStorePort["listSubagentDeliverables"]>(),
      copyForFork,
    };

    const store = {
      getSessionById: vi
        .fn<AgentRunnerStore["getSessionById"]>()
        .mockResolvedValue(makeSession("s1")),
      listTurnSummaries: vi
        .fn<AgentRunnerStore["listTurnSummaries"]>()
        .mockResolvedValue(branchTurns),
      saveSession: vi
        .fn<AgentRunnerStore["saveSession"]>()
        .mockResolvedValue(true),
    } as unknown as AgentRunnerStore;

    const runner = createAgentRunner({
      store,
      resolveHost: () => Promise.reject(new Error("must not resolve host")),
      deliverables,
    });

    const forked = await runner.fork("s1", "a1");

    expect(copyForFork).toHaveBeenCalledOnce();
    const call = copyForFork.mock.calls[0]?.[0];
    expect(call).toBeDefined();
    expect({
      sourceSessionId: call?.sourceSessionId,
      targetSessionId: call?.targetSessionId,
      targetBotId: call?.targetBotId,
      upToTurnIds: [...(call?.upToTurnIds ?? [])],
      forkedAt: call?.forkedAt,
    }).toStrictEqual({
      sourceSessionId: "s1",
      targetSessionId: forked.sessionId,
      targetBotId: "bot-1",
      upToTurnIds: ["u1", "a1"],
      forkedAt: 200,
    });
  });
});
