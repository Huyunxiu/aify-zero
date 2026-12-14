import { describe, expect, test } from "vitest";

import {
  ARTIFACT_KINDS,
  isArtifactDigest,
  isValidArtifactKey,
} from "../src/artifact";
import {
  BOT_TOOL_GROUPS,
  CUSTOM_BOT_TOOL_GROUPS,
  DEFAULT_BOT_TOOL_GROUPS,
  botToolGroupsInputSchema,
} from "../src/bot";
import {
  applyStepSummaryDelta,
  emptyTurnSummary,
  summarizeTurn,
  unrecordedRequestOf,
} from "../src/session-event";
import type { AgentAssistantStep, AgentTurn } from "../src/types";

describe("artifact protocol", () => {
  test("validates 64-char lower-case hex digests and rejects invalid values", () => {
    expect(isArtifactDigest("a".repeat(64))).toBeTruthy();
    expect(isArtifactDigest("0123456789abcdef".repeat(4))).toBeTruthy();
    expect(isArtifactDigest("A".repeat(64))).toBeFalsy();
    expect(isArtifactDigest("a".repeat(63))).toBeFalsy();
    expect(isArtifactDigest("../etc/passwd")).toBeFalsy();
  });

  test("validates session-scoped artifact keys", () => {
    expect(
      ["nav-preview", "landing.v1_final"].map(isValidArtifactKey)
    ).toStrictEqual([true, true]);
    expect(
      ["", "-leading-dash", "UpperCase", "has space", "a".repeat(81)].map(
        isValidArtifactKey
      )
    ).toStrictEqual([false, false, false, false, false]);
  });

  test("includes artifacts in bot tool groups with backwards-compatible input schema", () => {
    expect(BOT_TOOL_GROUPS).toContain("artifacts");
    expect(CUSTOM_BOT_TOOL_GROUPS.artifacts).toBeTruthy();
    expect(DEFAULT_BOT_TOOL_GROUPS.artifacts).toBeTruthy();

    const legacyPayload = {
      files: true,
      shell: true,
      web: true,
      jobs: true,
      timers: true,
      subagent: true,
    };
    const parsed = botToolGroupsInputSchema.parse(legacyPayload);
    expect(parsed.artifacts).toBeUndefined();
  });

  test("collects settled present-artifact summaries in TurnSummary", () => {
    const artifact = {
      artifactId: "art-1",
      key: "landing-page",
      revisionNumber: 2,
      title: "Landing Page",
      kind: ARTIFACT_KINDS[2],
    };
    const step: AgentAssistantStep<any> = {
      id: "s1",
      type: "assistant",
      createdAt: 100,
      completedAt: 200,
      status: "done",
      request: unrecordedRequestOf("test-model"),
      content: [
        {
          type: "tool-present-artifact",
          toolCallId: "tc-art",
          rawInput: "{}",
          state: "output-available",
          input: {
            key: "landing-page",
            title: "Landing Page",
            paths: ["index.html"],
          },
          output: {
            output: "Presented landing-page (v2)",
            code: "ok",
            metadata: { artifact },
          },
        },
      ],
    };
    const turn: AgentTurn = {
      id: "t1",
      type: "assistant",
      createdAt: 100,
      status: "done",
      content: [step],
    };

    const summary = summarizeTurn(turn);
    expect(summary.artifacts).toStrictEqual([artifact]);

    const deltaSummary = applyStepSummaryDelta(
      emptyTurnSummary(),
      0,
      undefined,
      step
    );
    expect(deltaSummary.artifacts).toStrictEqual([artifact]);
  });
});
