import type { Meta, StoryObj } from "@storybook/react-vite";
import type { AgentToolSet, AgentTurn } from "@workspace/agent-client";
import type { ChatStatus } from "ai";
import { fn, userEvent, within } from "storybook/test";

import { useSeededDraft } from "../../../.storybook/fixtures/draft";
import {
  backgroundActivity,
  breakdown,
  commands,
  effort,
  idleActivity,
  inboxItems,
  metrics,
  models,
  pendingQuestionnaire,
  projects,
  sampleRunProgress,
  selectedModel,
  skills,
  waitingActivities,
} from "../../../.storybook/fixtures/session";
import { i18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { BackgroundActivityProvider } from "../background-activity/context";
import type { SessionComposerProps } from "./session-composer";
import { SessionComposer } from "./session-composer";

/** What a story controls. The Draft and the activity value come from them. */
type SessionComposerStoryArgs = {
  /** How many image Attachments the Draft holds. */
  attachments: number;
  /** Whether background work runs above the Composer. */
  hasBackgroundUnits: boolean;
  /** Whether a Subagent waits on one Tool decision. */
  hasSubagentApproval: boolean;
  /** Whether an active Run Progress bar is shown in the Background Dock. */
  hasRunProgress: boolean;
  /** Whether Run Guard interrupted the last turn. */
  hasInterruptedTurn: boolean;
  /** Whether the Bot's Model no longer resolves. */
  hasMissingModel: boolean;
  /** Whether the server holds items for the next run. */
  hasPendingMessages: boolean;
  /** Whether a held questionnaire takes the Composer's place. */
  hasQuestionnaire: boolean;
  /** Whether the block sits in a split panel instead of a full window. */
  isNarrow: boolean;
  /** Whether the session keeps its project. */
  projectLocked: boolean;
  /** The state of the current turn. */
  status: ChatStatus;
  /** The footprint of the next prompt. */
  usedTokens: number;
  /** The text the editor holds. */
  text: string;
};

/** The callbacks a story reports. Actions shows each call. */
const actions = {
  onApprovalPolicyChange: fn(),
  onBusyModeChange: fn(),
  onCompact: fn(),
  onConfigureModel: fn(),
  onContinueInterrupted: fn(),
  onModelChange: fn(),
  onModelEffortChange: fn(),
  onProjectChange: fn(),
  onQueueCancel: fn(),
  onQueueClear: fn(),
  onQueueSend: fn(),
  onRespond: fn(),
  onSubmit: fn(),
  onStop: fn(),
  onStopReplyOnly: fn(),
} satisfies Pick<
  SessionComposerProps,
  | "onApprovalPolicyChange"
  | "onBusyModeChange"
  | "onCompact"
  | "onConfigureModel"
  | "onContinueInterrupted"
  | "onModelChange"
  | "onModelEffortChange"
  | "onProjectChange"
  | "onQueueCancel"
  | "onQueueClear"
  | "onQueueSend"
  | "onRespond"
  | "onSubmit"
  | "onStop"
  | "onStopReplyOnly"
>;

/**
 * A turn that Run Guard interrupted.
 *
 * The bar reads only the last turn and the reason, so the story needs no
 * transcript content.
 */
const INTERRUPTED_TURN: AgentTurn<AgentToolSet> = {
  id: "turn-interrupted",
  type: "assistant",
  status: "interrupted",
  interruptReason: "budget",
  createdAt: 100,
  completedAt: 200,
  content: [],
};

const SessionComposerStory = ({
  attachments,
  hasBackgroundUnits,
  hasSubagentApproval,
  hasInterruptedTurn,
  hasMissingModel,
  hasPendingMessages,
  hasQuestionnaire,
  hasRunProgress,
  isNarrow,
  projectLocked,
  status,
  text,
  usedTokens,
}: SessionComposerStoryArgs) => {
  const draft = useSeededDraft({ attachments, text });
  const generating = status === "submitted" || status === "streaming";
  const runProgress = hasRunProgress ? sampleRunProgress() : undefined;
  const activityValue = hasSubagentApproval
    ? backgroundActivity(waitingActivities(), runProgress)
    : hasBackgroundUnits
      ? backgroundActivity(undefined, runProgress)
      : runProgress === undefined
        ? idleActivity()
        : { ...idleActivity(), runProgress };

  return (
    <div className="flex min-h-screen w-full flex-col justify-end">
      <div
        className={cn(
          "mx-auto w-full",
          isNarrow ? "max-w-[420px]" : "max-w-4xl"
        )}
      >
        <div className="sticky bottom-0 z-1 w-full">
          <BackgroundActivityProvider value={activityValue}>
            <SessionComposer
              {...actions}
              approvalPolicy="edit"
              breakdown={breakdown}
              commands={commands}
              compactDisabled={generating}
              draft={draft}
              maxTokens={100_000}
              metrics={metrics}
              missingModel={
                hasMissingModel
                  ? { modelId: "deepseek-v4", providerId: "deepseek" }
                  : undefined
              }
              model={selectedModel}
              modelEffort={effort}
              models={models}
              pendingMessages={hasPendingMessages ? inboxItems : []}
              pendingQuestionnaire={
                hasQuestionnaire ? pendingQuestionnaire() : undefined
              }
              projectId={projects[0]?.id}
              projectLocked={projectLocked}
              projects={projects}
              revisionKey="story-revision"
              skills={skills}
              status={status}
              turns={hasInterruptedTurn ? [INTERRUPTED_TURN] : []}
              unloadedTurnCount={0}
              usedTokens={usedTokens}
            />
          </BackgroundActivityProvider>
        </div>
      </div>
    </div>
  );
};

/**
 * Opens the Context Occupancy Popover.
 *
 * The trigger is the footer gauge. It exists only while the window holds a
 * footprint, so a story that asks for none has nothing to click.
 */
const openContextPopover = async (canvasElement: HTMLElement) => {
  await userEvent.click(
    within(canvasElement).getByRole("button", {
      name: i18n.t("metrics.context.label"),
    })
  );
};

const meta = {
  title: "Blocks/SessionComposer",
  args: {
    attachments: 0,
    hasBackgroundUnits: false,
    hasSubagentApproval: false,
    hasInterruptedTurn: false,
    hasMissingModel: false,
    hasPendingMessages: false,
    hasQuestionnaire: false,
    hasRunProgress: false,
    isNarrow: false,
    projectLocked: false,
    status: "ready",
    text: "",
    usedTokens: 40_000,
  },
  argTypes: {
    status: {
      control: "select",
      options: ["ready", "submitted", "streaming", "error"],
    },
  },
  parameters: { layout: "fullscreen" },
  render: (args) => <SessionComposerStory {...args} />,
} satisfies Meta<SessionComposerStoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

/** An idle turn: the footer toolbar, and the project row below the Composer. */
export const Idle: Story = {};

/** A turn in flight with a Draft: Queue and Steer replace Stop and Send. */
export const Generating: Story = {
  args: { status: "streaming", text: "Keep the workbench local." },
};

/** A run with an empty Draft: Stop and its options come back alone. */
export const GeneratingEmptyDraft: Story = {
  args: { status: "streaming", text: "" },
};

/** Queued items and running units above the Composer, at the same time. */
export const QueuedAndBackgroundWork: Story = {
  args: {
    hasBackgroundUnits: true,
    hasPendingMessages: true,
    hasRunProgress: true,
    status: "streaming",
    text: "Steer the reply while the queue waits.",
  },
};

/** Run Progress alone in the Background Dock above the Composer. */
export const RunProgressOnly: Story = {
  args: {
    hasRunProgress: true,
    status: "streaming",
    text: "",
  },
};

/** The Bot points at a Model that settings no longer resolve. */
export const MissingModel: Story = {
  args: { hasMissingModel: true },
};

/** Run Guard interrupted the last turn, so the bar offers Continue. */
export const RunGuardInterrupted: Story = {
  args: { hasInterruptedTurn: true },
};

/** Every surface above the Composer, all at once. */
export const EverythingAboveComposer: Story = {
  args: {
    hasBackgroundUnits: true,
    hasInterruptedTurn: true,
    hasMissingModel: true,
    hasPendingMessages: true,
    hasRunProgress: true,
    hasSubagentApproval: true,
  },
};

/** A held questionnaire takes the Composer's place. */
export const QuestionnaireTakeover: Story = {
  args: { hasQuestionnaire: true },
};

/** A split session panel: the footer toolbar must wrap and stay usable. */
export const NarrowPanel: Story = {
  args: { isNarrow: true, text: "Check the footer in a narrow pane." },
};

/** A split panel with a run in flight: Queue and Steer stay whole. */
export const NarrowRunning: Story = {
  args: {
    isNarrow: true,
    status: "streaming",
    text: "Steer the reply in a narrow pane.",
  },
};

/**
 * The Context Occupancy Popover open: what fills the window.
 */
export const ContextPopover: Story = {
  play: ({ canvasElement }) => openContextPopover(canvasElement),
};

/**
 * No footprint yet: the gauge is absent, and so is its Popover.
 *
 * The footer keeps its other tools; an empty window has nothing to report.
 */
export const ContextEmpty: Story = {
  args: { usedTokens: 0 },
};

/**
 * The window nearly full: the gauge turns destructive and the Popover offers
 * Compact.
 *
 * The breakdown stays a real one, so a long Context File path shows how a row
 * truncates beside its share.
 */
export const ContextFull: Story = {
  args: { usedTokens: 96_000 },
  play: ({ canvasElement }) => openContextPopover(canvasElement),
};

/** The limits: a long text, several Attachments, and work in every kind. */
export const WorstCase: Story = {
  args: {
    attachments: 6,
    hasBackgroundUnits: true,
    hasPendingMessages: true,
    status: "streaming",
    text: "Long text that wraps over several lines and pushes the footer down while the work runs and the queue waits.",
    usedTokens: 96_000,
  },
};
