import type {
  BackgroundSubagentItem,
  SubagentPendingApproval,
} from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { formatApprovalToolName } from "../src/blocks/approval/approval-card";
import { BackgroundActivityProvider } from "../src/blocks/background-activity/context";
import type { BackgroundActivityValue } from "../src/blocks/background-activity/context";
import { SubagentApprovalBar } from "../src/blocks/background-activity/subagent-approval-bar";
import "../src/i18n";
import { rowControls } from "./support/activity-row";
import { delegatedBot } from "./support/delegated-bot";
import { emptyJobOutput } from "./support/session-composer-fixtures";

const pendingApproval = (
  overrides: Partial<SubagentPendingApproval> = {}
): SubagentPendingApproval => ({
  approvalId: "approval-1",
  createdAt: 1,
  inputText: '{\n  "id": "record-1"\n}',
  stepId: "step-1",
  toolCallId: "call-1",
  toolName: "guard__destroy",
  turnId: "turn-1",
  ...overrides,
});

const waitingSubagent = (
  overrides: Partial<BackgroundSubagentItem> = {}
): BackgroundSubagentItem => ({
  createdAt: 1,
  description: "Destroy the record",
  name: "AGENT-1",
  pendingApprovals: [pendingApproval()],
  sessionId: "child-1",
  status: "wait_review",
  subagentType: "general",
  updatedAt: 2,
  ...overrides,
});

const activityValue = (
  subagents: BackgroundSubagentItem[]
): BackgroundActivityValue => ({
  activities: { jobs: [], subagents, timers: [] },
  controls: rowControls,
  counts: {
    active: subagents.length,
    jobs: 0,
    subagents: subagents.length,
    timers: 0,
  },
  groups: { jobs: [], subagents: [], timers: [] },
  loaded: true,
  openJobOutput: () => Promise.resolve(emptyJobOutput()),
  openPanel: () => {},
  refresh: () => {},
  selectSubagent: () => {},
});

const dockOf = (subagents: BackgroundSubagentItem[]) =>
  renderToStaticMarkup(
    <BackgroundActivityProvider value={activityValue(subagents)}>
      <SubagentApprovalBar />
    </BackgroundActivityProvider>
  );

describe("the Subagent approval bar", () => {
  test("draws nothing while no Subagent waits for a decision", () => {
    expect(dockOf([])).toBe("");
    expect(
      dockOf([waitingSubagent({ pendingApprovals: [], status: "running" })])
    ).toBe("");
  });

  test("names the Subagent and the real Tool, and opens the one decision", () => {
    const markup = dockOf([waitingSubagent()]);

    expect(markup).toContain("AGENT-1");
    // An MCP Tool reads as `server · tool`, so the reader sees which one runs.
    expect(markup).toContain("guard · destroy");
    expect(markup).toContain(">Allow once<");
    // One decision is the whole list, so it needs no control to open.
    expect(markup).not.toContain(">Review<");
    expect(markup).not.toContain("Needs you");
  });

  test("names the Delegated Bot that asked, with its face", () => {
    const markup = dockOf([
      waitingSubagent({ delegateBot: delegatedBot, name: "AGENT-2" }),
    ]);

    expect(markup).toContain("Reviewer");
    expect(markup).not.toContain("AGENT-2");
  });

  test("draws the Tool input with the one card", () => {
    const markup = dockOf([waitingSubagent()]);

    // The bar shows the input at once, in the same place as the transcript.
    expect(markup).toContain("record-1");
    expect(markup).not.toContain('aria-label="Input"');
  });

  test("pages through several decisions, one card at a time", () => {
    const markup = dockOf([
      waitingSubagent(),
      waitingSubagent({ sessionId: "child-2", name: "AGENT-3" }),
    ]);

    expect(markup).toContain("1 of 2");
    expect(markup).toContain("Previous decision");
    // One card, and the control that folds the strip away.
    expect(markup.match(/>Allow once</gu) ?? []).toHaveLength(1);
    expect(markup).toContain('aria-label="Later"');
  });

  test("draws the reason and the rule offers with the open card", () => {
    const markup = dockOf([
      waitingSubagent({
        pendingApprovals: [
          pendingApproval({
            requestReason: "Escalated by Approval Judge.",
            descriptor: {
              suggestion: {
                rule: {
                  kind: "mcp",
                  toolName: "guard__destroy",
                  serverName: "guard",
                },
                persistentScope: "project",
              },
            },
          }),
        ],
      }),
    ]);

    expect(markup).toContain("Escalated by Approval Judge.");
    expect(markup).toContain("in this session");
  });
});

describe(formatApprovalToolName, () => {
  test("reads an MCP Tool as its server and tool", () => {
    expect(formatApprovalToolName("guard__destroy")).toBe("guard · destroy");
  });

  test("keeps a built-in Tool's own name", () => {
    expect(formatApprovalToolName("write-file")).toBe("write-file");
  });
});
