import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ChatStatus } from "ai";
import { fn } from "storybook/test";

import { useSeededDraft } from "../../.storybook/fixtures/draft";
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
  selectedModel,
  skills,
} from "../../.storybook/fixtures/session";
import type { SubmitMode } from "../lib/session-client";
import { cn } from "../lib/utils";
import type { SessionComposerProps } from "./session-composer";
import { SessionComposer } from "./session-composer";

/** What a story controls. The Draft and the activity value come from them. */
type SessionComposerStoryArgs = {
  /** How many image Attachments the Draft holds. */
  attachments: number;
  /** What Enter and Send mean while a turn runs. */
  busyMode: SubmitMode;
  /** Whether background work runs above the Composer. */
  hasBackgroundUnits: boolean;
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
  onModelChange: fn(),
  onModelEffortChange: fn(),
  onProjectChange: fn(),
  onQueueCancel: fn(),
  onQueueClear: fn(),
  onQueueSend: fn(),
  onRespond: fn(),
  onSubmit: fn(),
  onStop: fn(),
} satisfies Pick<
  SessionComposerProps,
  | "onApprovalPolicyChange"
  | "onBusyModeChange"
  | "onCompact"
  | "onConfigureModel"
  | "onModelChange"
  | "onModelEffortChange"
  | "onProjectChange"
  | "onQueueCancel"
  | "onQueueClear"
  | "onQueueSend"
  | "onRespond"
  | "onSubmit"
  | "onStop"
>;

const SessionComposerStory = ({
  attachments,
  busyMode,
  hasBackgroundUnits,
  hasMissingModel,
  hasPendingMessages,
  hasQuestionnaire,
  isNarrow,
  projectLocked,
  status,
  text,
  usedTokens,
}: SessionComposerStoryArgs) => {
  const draft = useSeededDraft({ attachments, text });
  const generating = status === "submitted" || status === "streaming";

  return (
    <div className="flex min-h-screen w-full flex-col justify-end">
      <div
        className={cn(
          "mx-auto w-full",
          isNarrow ? "max-w-[420px]" : "max-w-4xl"
        )}
      >
        <div className="sticky bottom-0 z-1 w-full">
          <SessionComposer
            {...actions}
            activity={
              hasBackgroundUnits ? backgroundActivity() : idleActivity()
            }
            approvalPolicy="edit"
            breakdown={breakdown}
            busyMode={busyMode}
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
            turns={[]}
            unloadedTurnCount={0}
            usedTokens={usedTokens}
          />
        </div>
      </div>
    </div>
  );
};

const meta = {
  title: "Blocks/SessionComposer",
  args: {
    attachments: 0,
    busyMode: "steering",
    hasBackgroundUnits: false,
    hasMissingModel: false,
    hasPendingMessages: false,
    hasQuestionnaire: false,
    isNarrow: false,
    projectLocked: false,
    status: "ready",
    text: "",
    usedTokens: 40_000,
  },
  argTypes: {
    busyMode: { control: "inline-radio", options: ["steering", "followup"] },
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

/** An idle turn with the whole footer toolbar. */
export const Idle: Story = {};

/** A turn in flight with a Draft: Queue and Steer replace Stop and Send. */
export const Generating: Story = {
  args: { status: "streaming", text: "Keep the workbench local." },
};

/** A run with an empty Draft: Stop and Send come back. */
export const GeneratingEmptyDraft: Story = {
  args: { status: "streaming", text: "" },
};

/** Queued items and running units above the Composer, at the same time. */
export const QueuedAndBackgroundWork: Story = {
  args: {
    hasBackgroundUnits: true,
    hasPendingMessages: true,
    status: "streaming",
    text: "Steer the reply while the queue waits.",
  },
};

/** The Bot points at a Model that settings no longer resolve. */
export const MissingModel: Story = {
  args: { hasMissingModel: true },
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
