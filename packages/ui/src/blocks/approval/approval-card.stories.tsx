/**
 * The one approval card, as each surface draws it.
 *
 * The card owns the question, the answers, their order, and their keys. Each
 * mount supplies its own frame around it.
 */
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ApprovalRequestDescriptor } from "@workspace/agent-client";
import { fn, userEvent, within } from "storybook/test";

import {
  activities,
  backgroundActivity,
} from "../../../.storybook/fixtures/session";
import { BackgroundActivityProvider } from "../background-activity/context";
import { SubagentApprovalBar } from "../background-activity/subagent-approval-bar";
import { APPROVAL_CARD_SURFACE, ApprovalCard } from "./approval-card";

const COMMAND_OFFER: ApprovalRequestDescriptor = {
  suggestion: {
    rule: {
      kind: "command",
      tool: "bash",
      command: "rm -rf packages/ui/dist",
      cwd: "/repo",
    },
    persistentScope: "project",
  },
};

const Frame = ({ children }: { readonly children: React.ReactNode }) => (
  <div className="@container mx-auto w-full max-w-3xl p-6">
    <div className={APPROVAL_CARD_SURFACE}>{children}</div>
  </div>
);

const meta = {
  title: "Blocks/ApprovalCard",
  component: ApprovalCard,
  args: {
    onRespond: fn(),
    toolName: "bash",
  },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ApprovalCard>;

export default meta;
type Story = StoryObj<typeof ApprovalCard>;

/** The conversation mount: the question, the evidence, four rows. */
export const Conversation: Story = {
  args: {
    descriptor: COMMAND_OFFER,
    payload: {
      note: "Runs in: /repo",
      text: "rm -rf packages/ui/dist",
    },
    requestReason:
      "This command deletes files. The policy asks before a delete.",
  },
  render: (args) => (
    <Frame>
      <ApprovalCard {...args} />
    </Frame>
  ),
};

/** No rule to save, so the card draws two rows and numbers them in order. */
export const WithoutRule: Story = {
  args: {
    payload: { text: "pnpm exec playwright test" },
    requestReason: "The policy asks before a shell command.",
  },
  render: (args) => (
    <Frame>
      <ApprovalCard {...args} />
    </Frame>
  ),
};

/** The answered state keeps one line: the decision, its scope, its reason. */
export const Answered: Story = {
  args: { approved: true, outcome: { allowRuleScope: "project" } },
  render: (args) => (
    <Frame>
      <ApprovalCard {...args} />
    </Frame>
  ),
};

/** A denial keeps the sentence the person gave with it. */
export const Denied: Story = {
  args: { approved: false, reason: "Use the staging branch" },
  render: (args) => (
    <Frame>
      <ApprovalCard {...args} />
    </Frame>
  ),
};

const WAITING = {
  ...activities(),
  subagents: [
    {
      createdAt: Date.now() - 60_000,
      description: "Find which stories a block needs",
      name: "Stories scout",
      runningSince: Date.now() - 50_000,
      sessionId: "subagent-1",
      status: "running" as const,
      subagentType: "explore",
      updatedAt: Date.now(),
      pendingApprovals: [
        {
          approvalId: "approval-mcp-held",
          createdAt: Date.now(),
          inputText: JSON.stringify({ issue: "AIFYO-269" }, null, 2),
          requestReason: "This MCP tool sits outside the Fast Path.",
          descriptor: {
            suggestion: {
              rule: {
                kind: "mcp" as const,
                serverName: "github",
                toolName: "mcp__github__get_issue",
              },
              persistentScope: "project" as const,
            },
          },
          stepId: "step-1",
          toolCallId: "call-mcp-held",
          toolName: "mcp__github__get_issue",
          turnId: "turn-1",
        },
      ],
    },
  ],
};

/** The bar mount with one decision: the card draws at once. */
export const ApprovalBar: Story = {
  render: () => (
    <div className="@container mx-auto flex w-full max-w-3xl flex-col p-6">
      <BackgroundActivityProvider value={backgroundActivity(WAITING)}>
        <SubagentApprovalBar />
      </BackgroundActivityProvider>
    </div>
  ),
};

/** Two decisions: one card, a pager at the right, and the Later icon. */
export const ApprovalBarMany: Story = {
  render: () => {
    const [first] = WAITING.subagents;
    if (first === undefined) {
      return <div />;
    }

    const waiting = {
      ...WAITING,
      subagents: [
        first,
        {
          ...first,
          name: "Stories pair",
          sessionId: "subagent-2",
          pendingApprovals: (first.pendingApprovals ?? []).map((approval) => ({
            ...approval,
            approvalId: `${approval.approvalId}-2`,
          })),
        },
      ],
    };

    return (
      <div className="@container mx-auto flex w-full max-w-3xl flex-col p-6">
        <BackgroundActivityProvider value={backgroundActivity(waiting)}>
          <SubagentApprovalBar />
        </BackgroundActivityProvider>
      </div>
    );
  },
};

/** Later folds the strip to one line, and Show brings it back. */
export const ApprovalBarFolded: Story = {
  render: ApprovalBarMany.render,
  play: async ({ canvasElement }) => {
    await userEvent.click(
      within(canvasElement).getByRole("button", { name: "Later" })
    );
  },
};
