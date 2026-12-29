import type {
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentToolSet,
  TurnDeliverableSummary,
  TurnSummary,
} from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import {
  collectTurnDeliverables,
  DeliverableStrip,
} from "../src/blocks/preview/deliverable-strip";
import { AssistantMessage } from "../src/blocks/transcript/assistant-message";
import "../src/i18n";
import { renderWithOpener } from "./support/subagent-opener";

function emptySummary(
  deliverables?: TurnSummary["deliverables"],
  artifacts?: TurnSummary["artifacts"]
): TurnSummary {
  return {
    stepCount: 1,
    hasChain: true,
    toolCount: 1,
    failedToolCount: 0,
    awaitingApprovalCount: 0,
    changedFiles: [],
    textPartCount: 1,
    chainPartCount: 1,
    subagentStepSeqs: [],
    pendingStepSeqs: [],
    startedSubagentIds: [],
    startedJobIds: [],
    ...(deliverables === undefined ? {} : { deliverables }),
    ...(artifacts === undefined ? {} : { artifacts }),
  };
}

function turnWithPresentedDeliverable(
  deliverable: TurnDeliverableSummary
): AgentAssistantTurn<AgentToolSet> {
  return {
    id: "turn-dlv-1",
    type: "assistant",
    createdAt: 1,
    status: "done",
    content: [
      {
        id: "step-1",
        type: "assistant",
        request: unrecordedRequestOf("test-model"),
        createdAt: 1,
        status: "done",
        content: [
          {
            type: "tool-present-deliverable",
            toolCallId: "tc-1",
            rawInput: "",
            state: "output-available",
            input: {
              key: deliverable.key,
              title: deliverable.title,
              paths: ["dist/report.html"],
            },
            output: {
              code: "ok",
              output: "Presented",
              metadata: { deliverable },
            },
          },
          {
            type: "text",
            text: "Done.",
            createdAt: 2,
            state: "done",
          },
        ],
      } as AgentAssistantStep<AgentToolSet>,
    ],
  };
}

describe(DeliverableStrip, () => {
  test("merges and deduplicates persisted deliverables and legacy artifact pointers with live tool results", () => {
    const landing: TurnDeliverableSummary = {
      deliverableId: "dlv-1",
      key: "landing",
      revisionNumber: 2,
      title: "Landing Report",
      kind: "document",
    };
    const chart: TurnDeliverableSummary = {
      deliverableId: "dlv-2",
      key: "chart",
      revisionNumber: 1,
      title: "Sales Chart",
      kind: "image",
    };
    const turn = turnWithPresentedDeliverable(landing);
    const collected = collectTurnDeliverables(
      turn,
      emptySummary(
        [landing, chart],
        [
          {
            artifactId: "dlv-3",
            key: "legacy",
            revisionNumber: 1,
            title: "Legacy CSV",
            kind: "csv",
          },
        ]
      )
    );

    expect(
      collected.map(
        (item) => `${item.deliverableId}:v${item.revisionNumber}:${item.kind}`
      )
    ).toStrictEqual([
      "dlv-1:v2:document",
      "dlv-2:v1:image",
      "dlv-3:v1:spreadsheet",
    ]);
  });

  test("renders nothing when deliverables list is empty", () => {
    expect(renderToStaticMarkup(<DeliverableStrip deliverables={[]} />)).toBe(
      ""
    );
  });

  test("renders output cards at bottom of AssistantMessage", () => {
    const item: TurnDeliverableSummary = {
      deliverableId: "dlv-9",
      key: "report",
      revisionNumber: 3,
      title: "Monthly Report",
      kind: "document",
    };
    const html = renderWithOpener(
      <AssistantMessage
        summary={emptySummary([item])}
        turn={turnWithPresentedDeliverable(item)}
      />
    );

    expect(html).toContain('data-part="deliverable-strip"');
    expect(html).toContain("Monthly Report");
    expect(html).toContain("v3");
  });
});
