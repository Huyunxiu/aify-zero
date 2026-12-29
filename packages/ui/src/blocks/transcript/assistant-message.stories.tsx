import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import type { TurnSelections } from "../../../.storybook/fixtures/turn";
import {
  botIdentity,
  everyStepParts,
  APPROVAL_CASES,
  stepChainTurn,
  stepPageStates,
  subagentStatuses,
} from "../../../.storybook/fixtures/turn";
import { i18n } from "../../i18n";
import type { QuestionnairePlacement } from "../approval/questionnaire";
import { StepView } from "../steps/registry";
import { AssistantMessage } from "./assistant-message";
import type { ToolApprovalAnswer } from "./chain-of-turn";
import {
  AgentActivity,
  AgentActivityContent,
  AgentActivityHeader,
} from "./chain-of-turn";
import { formatDuration, getPartStatus } from "./tool-step";

/** The four paged states a story can show, or none. */
type PageState = "none" | keyof ReturnType<typeof stepPageStates>;

/** What a story controls. */
type AssistantMessageStoryArgs = TurnSelections & {
  /** Which page state of the chain the story draws. */
  page: PageState;
  /** Where a held questionnaire draws its form. */
  questionnairePlacement: QuestionnairePlacement;
  /** The width of the column the message is drawn in. */
  width: "wide" | "narrow";
  onFork: (turnId: string) => void;
  onLoadTurnSteps: (turnId: string) => void;
  onRespondToolApproval: (
    approvalId: string,
    approved: boolean,
    answer?: ToolApprovalAnswer
  ) => void;
};

/**
 * The column a story draws in.
 *
 * The container rule decides whether the avatar column shows, so the column
 * must be a container query container: without one, the face never appears and
 * every story would draw the narrow layout.
 */
const Frame = ({
  children,
  width,
}: {
  readonly children: ReactNode;
  readonly width: "wide" | "narrow";
}) => (
  <div
    className={
      width === "narrow"
        ? "@container mx-auto w-full max-w-[380px] p-6"
        : "@container mx-auto w-full max-w-3xl p-6"
    }
  >
    {children}
  </div>
);

const MessageStory = (args: AssistantMessageStoryArgs) => {
  const turn = stepChainTurn(args);
  const pages = stepPageStates(turn);

  return (
    <AssistantMessage
      bot={botIdentity}
      onFork={args.onFork}
      onLoadTurnSteps={args.onLoadTurnSteps}
      onRespondToolApproval={args.onRespondToolApproval}
      questionnairePlacement={args.questionnairePlacement}
      subagentStatuses={subagentStatuses}
      turn={turn}
      turnStepState={args.page === "none" ? undefined : pages[args.page]}
    />
  );
};

/**
 * Opens the Turn Usage Popover.
 *
 * The action row stays at zero opacity and zero pointer events until the
 * pointer enters the message, and a synthetic pointer never makes the browser
 * match `:hover`. A keyboard reader reaches the button another way: focus turns
 * the row live through `group-focus-within`, and Enter opens the Popover. The
 * play takes that path, so it also proves the Popover needs no mouse.
 */
const openTurnUsage = async (canvasElement: HTMLElement) => {
  const trigger = within(canvasElement).getByRole("button", {
    name: i18n.t("metrics.turn.label"),
  });
  trigger.focus();
  await userEvent.keyboard("{Enter}");
};

const meta = {
  title: "Blocks/AssistantMessage",
  args: {
    answer: true,
    approval: "none",
    onFork: fn(),
    onLoadTurnSteps: fn(),
    onRespondToolApproval: fn(),
    page: "none",
    questionnairePlacement: "inline",
    status: "done",
    performance: true,
    subagent: false,
    usage: true,
    width: "wide",
  },
  argTypes: {
    answer: { control: "boolean" },
    approval: { control: "select", options: APPROVAL_CASES },
    onFork: { control: false },
    onLoadTurnSteps: { control: false },
    onRespondToolApproval: { control: false },
    page: {
      control: "select",
      options: [
        "none",
        "loading",
        "error",
        "hasMore",
        "loaded",
      ] satisfies PageState[],
    },
    questionnairePlacement: {
      control: "select",
      options: ["inline", "composer"] satisfies QuestionnairePlacement[],
    },
    status: {
      control: "select",
      options: [
        "streaming",
        "done",
        "wait_review",
        "aborted",
        "error",
      ] as const,
    },
    performance: { control: "boolean" },
    subagent: { control: "boolean" },
    usage: { control: "boolean" },
    width: { control: "select", options: ["wide", "narrow"] as const },
  },
  parameters: { layout: "fullscreen" },
  render: (args) => (
    <Frame width={args.width}>
      <MessageStory {...args} />
    </Frame>
  ),
} satisfies Meta<AssistantMessageStoryArgs>;

export default meta;
type Story = StoryObj<AssistantMessageStoryArgs>;

/** The turn both approval stories draw: one held command with a rule suggestion. */
const HELD_ARGS = {
  answer: false,
  approval: "command",
  status: "wait_review",
} as const;

/**
 * A settled turn: the chain, the answer, and the action row.
 *
 * The action row hides until the pointer enters the message, which is what the
 * narrow column proves too.
 */
export const DoneWithAnswer: Story = {};

/**
 * The Turn Usage Popover open: what one turn spent, and how long it took.
 *
 * The play opens it the way a reader does, which needs the hover first: the
 * action row is inert until the pointer enters the message.
 */
export const UsagePopover: Story = {
  play: ({ canvasElement }) => openTurnUsage(canvasElement),
};

/**
 * The same Popover on a turn saved before it reported time.
 *
 * The token rows stay and the performance section is absent: a legacy record
 * draws no zero and no placeholder.
 */
export const UsageWithoutPerformance: Story = {
  args: { performance: false },
  play: ({ canvasElement }) => openTurnUsage(canvasElement),
};

/** A turn still working: the header ticks and no answer exists yet. */
export const StreamingActive: Story = {
  args: { answer: false, status: "streaming" },
};

/** A turn the reader stopped before it wrote anything. */
export const AbortedNoAnswer: Story = {
  args: { answer: false, status: "aborted" },
};

/**
 * A turn held on a call the reader must answer.
 *
 * The policy names a rule it could save, so the card offers all four actions:
 * approve once, allow in this session, allow in this Project, and deny.
 */
export const PendingApproval: Story = { args: HELD_ARGS };

/**
 * The same card with a denial typed into its last row.
 *
 * The last row is the deny answer, so the story types where a person types.
 */
export const PendingApprovalDeny: Story = {
  args: HELD_ARGS,
  play: async ({ canvasElement }) => {
    // The label follows the toolbar language, so the play reads the same copy
    // the card does.
    await userEvent.type(
      within(canvasElement).getByRole("textbox", {
        name: i18n.t("approvalCard.denyPlaceholder"),
      }),
      "Use the staging branch"
    );
  },
};

/**
 * Enter in the last row sends the denial with the words it holds.
 *
 * The row is the deny answer itself, so no second step exists between the
 * words and the decision.
 */
export const PendingApprovalDenySent: Story = {
  args: HELD_ARGS,
  play: async ({ args, canvasElement }) => {
    await userEvent.type(
      within(canvasElement).getByRole("textbox", {
        name: i18n.t("approvalCard.denyPlaceholder"),
      }),
      "Use the staging branch{Enter}"
    );
    await expect(args.onRespondToolApproval).toHaveBeenCalledWith(
      "approval-call-bash-held",
      false,
      { reason: "Use the staging branch" }
    );
  },
};

/** A click on the first row answers the call once. */
export const PendingApprovalApprove: Story = {
  args: HELD_ARGS,
  play: async ({ args, canvasElement }) => {
    await userEvent.click(
      within(canvasElement).getByRole("button", {
        name: i18n.t("approvalCard.allowOnce"),
      })
    );
    await expect(args.onRespondToolApproval).toHaveBeenCalledWith(
      "approval-call-bash-held",
      true,
      undefined
    );
  },
};

/**
 * A digit moves the answer under the keyboard, and Enter sends it.
 *
 * The digits stay inside the card: the play focuses the first row, presses 3,
 * and proves the third row took the focus.
 */
export const PendingApprovalKeys: Story = {
  args: HELD_ARGS,
  play: async ({ canvasElement }) => {
    const first = within(canvasElement).getByRole("button", {
      name: i18n.t("approvalCard.allowOnce"),
    });
    first.focus();
    await userEvent.keyboard("3");
    await expect(document.activeElement?.textContent).toContain(
      i18n.t("approvalCard.allowProject", { subject: "this command" })
    );

    const field = within(canvasElement).getByRole("textbox", {
      name: i18n.t("approvalCard.denyPlaceholder"),
    });
    field.focus();
    await userEvent.keyboard("3");
    await expect(field).toHaveValue("3");
  },
};

/** A turn whose subagent is still running; its card sits below the header. */
export const SurfacedSubagent: Story = {
  args: { answer: false, status: "streaming", subagent: true },
};

/**
 * A turn whose steps arrive by page.
 *
 * The chain opens itself, because a paging row is only drawn inside an open
 * chain. The Controls then switch between the four paged states.
 */
export const PagedSteps: Story = {
  args: { page: "hasMore" },
  play: ({ canvasElement }) => {
    canvasElement
      .querySelector<HTMLButtonElement>("button[aria-expanded]")
      ?.click();
  },
};

/**
 * Every step view the registry draws, one row each.
 *
 * The chain is mounted directly with its content open: the message's own
 * collapse state starts closed, and this story is about the rows.
 */
export const EveryStep: Story = {
  render: (args) => (
    <Frame width={args.width}>
      <div className="pr-8">
        <AgentActivity defaultExpanded={new Set(["root"])}>
          <AgentActivityHeader path="root">Every step view</AgentActivityHeader>
          <AgentActivityContent path="root">
            {everyStepParts().map((part, index) => (
              <StepView
                duration={formatDuration(1200)}
                key={`${part.type}-${index}`}
                part={part}
                questionnairePlacement={args.questionnairePlacement}
                status={getPartStatus(part, "done")}
              />
            ))}
          </AgentActivityContent>
        </AgentActivity>
      </div>
    </Frame>
  ),
};

/** The same message in a narrow column: the avatar column is not drawn. */
export const NarrowPane: Story = { args: { width: "narrow" } };
