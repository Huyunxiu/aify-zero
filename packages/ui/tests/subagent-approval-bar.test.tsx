import type {
  BackgroundSubagentItem,
  SubagentPendingApproval,
} from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { BackgroundActivityProvider } from "../src/blocks/background-activity/context";
import type { BackgroundActivityValue } from "../src/blocks/background-activity/context";
import {
  formatApprovalToolName,
  SubagentApprovalBar,
} from "../src/blocks/background-activity/subagent-approval-bar";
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

  test("names the Subagent and the real Tool, with a decision on each row", () => {
    const markup = dockOf([waitingSubagent()]);

    expect(markup).toContain("AGENT-1");
    // An MCP Tool reads as `server · tool`, so the reader sees which one runs.
    expect(markup).toContain("guard · destroy");
    expect(markup).toContain(">Approve<");
    expect(markup).toContain(">Deny<");
    expect(markup).toContain('aria-label="Subagent approvals"');
  });

  test("names the Delegated Bot that asked, with its face", () => {
    const markup = dockOf([
      waitingSubagent({ delegateBot: delegatedBot, name: "AGENT-2" }),
    ]);

    expect(markup).toContain("Reviewer");
    expect(markup).not.toContain("AGENT-2");
  });

  test("keeps the Tool input behind the one control that opens it", () => {
    const markup = dockOf([waitingSubagent()]);

    expect(markup).toContain('aria-label="Input"');
    // The preview is rendered closed: a decided call hides its body until asked.
    expect(markup).not.toContain("record-1");
  });

  test("locks both decisions while a request is in flight", () => {
    const markup = renderToStaticMarkup(
      <BackgroundActivityProvider
        value={{
          ...activityValue([waitingSubagent()]),
          controls: {
            ...rowControls,
            pending: new Set(["approval:approval-1"]),
          },
        }}
      >
        <SubagentApprovalBar />
      </BackgroundActivityProvider>
    );

    expect(markup.match(/<button[^>]*disabled/g) ?? []).toHaveLength(2);
  });

  test("shows all four actions when suggestion is attached and displays requestReason", () => {
    const markup = renderToStaticMarkup(
      <BackgroundActivityProvider
        value={{
          ...activityValue([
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
                      label: "guard:destroy",
                      persistentScope: "project",
                    },
                  },
                }),
              ],
            }),
          ]),
          controls: {
            ...rowControls,
            pending: new Set(["approval:approval-1"]),
          },
        }}
      >
        <SubagentApprovalBar />
      </BackgroundActivityProvider>
    );

    expect(markup).toContain("Escalated by Approval Judge.");
    expect(markup).toContain(
      "Always allow &#x27;guard:destroy&#x27; in this session"
    );
    expect(markup).toContain(
      "Always allow &#x27;guard:destroy&#x27; in this project"
    );
    expect(markup.match(/<button[^>]*disabled/g) ?? []).toHaveLength(4);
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
