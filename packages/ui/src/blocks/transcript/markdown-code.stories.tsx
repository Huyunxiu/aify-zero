import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { expect, userEvent, within } from "storybook/test";

import {
  codeFence,
  incompleteFence,
  inlineCode,
  longLineFence,
  mermaid,
  mermaidError,
  noLanguageFence,
  worstCaseCode,
} from "../../../.storybook/fixtures/markdown";
import { MessageResponse } from "./message";

/** What a story controls. The text is the state, so a story fixes both values. */
type MarkdownCodeStoryArgs = {
  /** The markdown source. */
  source: string;
  /** Whether the turn writes. A fence stays open only while it does. */
  isAnimating: boolean;
};

/**
 * The frame that a story draws in.
 *
 * A code block scrolls sideways and scrolls inside its own body. Both depend on the
 * width, so the frame fixes one measure for every story.
 */
const Frame = ({ children }: { readonly children: ReactNode }) => (
  <div className="mx-auto w-full max-w-3xl p-6">{children}</div>
);

/**
 * The story draws the source through `MessageResponse`, which is what an answer uses.
 *
 * That component holds the rehype plugins, the CJK and math plugins, and the component
 * map. A story that assembles its own `Streamdown` would drift from them.
 */
const MarkdownCodeStory = ({ isAnimating, source }: MarkdownCodeStoryArgs) => (
  <Frame>
    <MessageResponse isAnimating={isAnimating}>{source}</MessageResponse>
  </Frame>
);

const meta = {
  title: "Blocks/MarkdownCode",
  args: { isAnimating: false, source: codeFence },
  argTypes: { isAnimating: { control: false }, source: { control: false } },
  parameters: { layout: "fullscreen" },
  render: (args) => <MarkdownCodeStory {...args} />,
} satisfies Meta<MarkdownCodeStoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

/** A fence that names a language: the header says it, and the lines carry numbers. */
export const Default: Story = {};

/** A fence with no language: the header falls back to `text`. */
export const NoLanguage: Story = { args: { source: noLanguageFence } };

/** Inline code keeps the measure of the prose. It is not a block. */
export const Inline: Story = { args: { source: inlineCode } };

/**
 * A line past the column: the wrap control is off, so the line scrolls.
 *
 * The play presses the control, so the folded state is one click from the shot.
 */
export const Wrap: Story = {
  args: { source: longLineFence },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const wrap = canvas.getByRole("button", { name: "Wrap lines" });

    await userEvent.click(wrap);

    await expect(wrap).toHaveAttribute("aria-pressed", "true");
  },
};

/**
 * A fence that the turn has not closed: the copy button waits for the end.
 *
 * The disabled copy needs `isAnimating`, and no shipping caller passes it today. So the
 * story draws the state the block is built for, not the state an answer shows. See
 * AIFY0-264.
 */
export const IncompleteFence: Story = {
  args: { isAnimating: true, source: incompleteFence },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);

    await expect(canvas.getByRole("button", { name: "Copy" })).toBeDisabled();
  },
};

/** A diagram: the chart library draws it inside the answer. */
export const Mermaid: Story = { args: { source: mermaid } };

/** A diagram that the chart library rejects: the error keeps the source readable. */
export const MermaidError: Story = { args: { source: mermaidError } };

/** The limits: a long token, 120 lines, Chinese text, an emoji, and an empty fence. */
export const WorstCase: Story = { args: { source: worstCaseCode } };
