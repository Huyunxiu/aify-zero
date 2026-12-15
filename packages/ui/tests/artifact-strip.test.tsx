import type {
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentToolSet,
  TurnArtifactSummary,
  TurnSummary,
} from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import {
  ArtifactStrip,
  collectTurnArtifacts,
} from "../src/blocks/artifact-strip";
import { AssistantMessage } from "../src/blocks/assistant-message";
import "../src/i18n";
import { renderWithOpener } from "./support/subagent-opener";

function emptySummary(artifacts?: TurnSummary["artifacts"]): TurnSummary {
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
    ...(artifacts === undefined ? {} : { artifacts }),
  };
}

function turnWithPresentedArtifact(
  artifact: TurnArtifactSummary
): AgentAssistantTurn<AgentToolSet> {
  return {
    id: "turn-art-1",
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
            type: "tool-present-artifact",
            toolCallId: "tc-1",
            rawInput: "",
            state: "output-available",
            input: {
              key: artifact.key,
              title: artifact.title,
              paths: ["dist/index.html"],
            },
            output: {
              code: "ok",
              output: "Presented",
              metadata: { artifact },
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

describe(ArtifactStrip, () => {
  test("merges and deduplicates persisted TurnSummary artifacts with live tool results", () => {
    const landing: TurnArtifactSummary = {
      artifactId: "art-1",
      key: "landing",
      revisionNumber: 2,
      title: "Landing Page",
      kind: "html",
    };
    const chart: TurnArtifactSummary = {
      artifactId: "art-2",
      key: "chart",
      revisionNumber: 1,
      title: "Sales Chart",
      kind: "image",
    };
    const turn = turnWithPresentedArtifact(landing);
    const collected = collectTurnArtifacts(
      turn,
      emptySummary([landing, chart])
    );

    expect(
      collected.map((item) => `${item.artifactId}:v${item.revisionNumber}`)
    ).toStrictEqual(["art-1:v2", "art-2:v1"]);
  });

  test("renders nothing when artifacts list is empty", () => {
    expect(renderToStaticMarkup(<ArtifactStrip artifacts={[]} />)).toBe("");
  });

  test("renders artifact cards at bottom of AssistantMessage", () => {
    const item: TurnArtifactSummary = {
      artifactId: "art-9",
      key: "report",
      revisionNumber: 3,
      title: "Monthly Report",
      kind: "markdown",
    };
    const html = renderWithOpener(
      <AssistantMessage
        summary={emptySummary([item])}
        turn={turnWithPresentedArtifact(item)}
      />
    );

    expect(html).toContain('data-part="artifact-strip"');
    expect(html).toContain("Monthly Report");
    expect(html).toContain("v3");
  });
});
