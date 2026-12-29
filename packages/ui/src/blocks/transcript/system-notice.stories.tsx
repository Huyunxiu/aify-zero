import type { Meta, StoryObj } from "@storybook/react-vite";
import { screen, userEvent, within } from "storybook/test";

import {
  failedJobNotice,
  jobOutputNotice,
  noticeParts,
  shortJobNotice,
  subagentCanceledNotice,
  subagentReportNotice,
  timerNotice,
  worstCaseNotice,
} from "../../../.storybook/fixtures/notice";
import type { SystemNoticeLabelKey } from "./system-notice";
import { SystemNotice } from "./system-notice";

/** What a story draws. The text is the state, so a story fixes both values. */
type SystemNoticeStoryArgs = {
  /** The source of the notice. It selects the inline summary. */
  labelKey: SystemNoticeLabelKey;
  /** The text that the producer wrote. */
  text: string;
};

/**
 * A notice in the column that the transcript uses, so the separator has the
 * width that a reader sees.
 */
const SystemNoticeStory = ({ labelKey, text }: SystemNoticeStoryArgs) => (
  <div className="mx-auto w-full max-w-3xl p-6">
    <SystemNotice labelKey={labelKey} parts={noticeParts(text)} />
  </div>
);

const meta = {
  title: "Blocks/SystemNotice",
  args: { labelKey: "jobNotice.marker", text: shortJobNotice },
  argTypes: { labelKey: { control: false }, text: { control: false } },
  parameters: { layout: "fullscreen" },
  render: (args) => <SystemNoticeStory {...args} />,
} satisfies Meta<SystemNoticeStoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

/** A job that finished clean: one row, and the command is the summary. */
export const JobFinished: Story = {};

/** A job that failed: the icon and the word both report the failure. */
export const JobFailed: Story = { args: { text: failedJobNotice } };

/** A subagent that was stopped: its own icon, and no failure word. */
export const SubagentCanceled: Story = {
  args: { labelKey: "subagentNotice.marker", text: subagentCanceledNotice },
};

/** A short report from a Delegated Bot: the report is the summary. */
export const SubagentReport: Story = {
  args: { labelKey: "subagentNotice.marker", text: subagentReportNotice },
};

/** A timer that fired: the text holds no status, so the icon is the clock. */
export const TimerFired: Story = {
  args: { labelKey: "timerNotice.marker", text: timerNotice },
};

/**
 * A notice with an output section: the row is a button, and the dialog holds
 * the full text. The play opens it, so the dialog is one click away from no
 * reader.
 */
export const JobOutput: Story = {
  args: { text: jobOutputNotice },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);

    // The label changes with the toolbar language, so the play finds the one
    // button of the row and not a name.
    await userEvent.click(canvas.getByRole("button"));

    // The dialog mounts in a portal, outside the canvas.
    await screen.findByRole("dialog");
  },
};

/** The limits: a command past one row, a failure word, and a long output. */
export const WorstCase: Story = { args: { text: worstCaseNotice } };
