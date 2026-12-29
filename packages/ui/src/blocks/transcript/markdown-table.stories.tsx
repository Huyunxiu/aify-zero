import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { expect, userEvent, within } from "storybook/test";

import {
  table,
  tallTable,
  wideTable,
  worstCaseTable,
} from "../../../.storybook/fixtures/markdown";
import { MessageResponse } from "./message";

/** What a story controls. The text is the state, so a story fixes it. */
type MarkdownTableStoryArgs = {
  /** The markdown source of the table. */
  source: string;
};

/**
 * The frame that a story draws in.
 *
 * A table scrolls sideways and scrolls inside its own body. Both depend on the width, so
 * the frame fixes one measure for every story.
 */
const Frame = ({ children }: { readonly children: ReactNode }) => (
  <div className="mx-auto w-full max-w-3xl p-6">{children}</div>
);

/**
 * The story draws the source through `MessageResponse`, which is what an answer uses.
 *
 * The table components join that component map, so a cell parses with the same inline
 * rules that a reader sees. A story that passes only the table components would draw a
 * code span in a cell with another renderer.
 */
const MarkdownTableStory = ({ source }: MarkdownTableStoryArgs) => (
  <Frame>
    <MessageResponse>{source}</MessageResponse>
  </Frame>
);

const meta = {
  title: "Blocks/MarkdownTable",
  args: { source: table },
  argTypes: { source: { control: false } },
  parameters: { layout: "fullscreen" },
  render: (args) => <MarkdownTableStory {...args} />,
} satisfies Meta<MarkdownTableStoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Three columns and three rows: the header stays above the body as it scrolls. */
export const Default: Story = {};

/** Eight columns: a cell stays on one line, so the reader scrolls sideways. */
export const Wide: Story = { args: { source: wideTable } };

/** Forty rows: the body scrolls inside the block, and the answer keeps its place. */
export const Tall: Story = { args: { source: tallTable } };

/**
 * The copy control: one press offers the table as Markdown, CSV, or TSV.
 *
 * The play opens the menu, so a shot shows the formats. It reads no clipboard: a
 * permission decides that, not the story.
 */
export const CopyMenu: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);

    // The trigger names itself through a title only, so the play finds it by title.
    await userEvent.click(canvas.getByTitle("Copy table"));

    for (const format of ["Markdown", "CSV", "TSV"]) {
      await expect(canvas.getByRole("button", { name: format })).toBeVisible();
    }
  },
};

/** The limits: a token with no break, Chinese text, an emoji, an empty cell, and alignments. */
export const WorstCase: Story = { args: { source: worstCaseTable } };
