import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { breakdown } from "../../../.storybook/fixtures/session";
import { ContextOccupancyPanel } from "./token-context";

/** What a story controls. */
type ContextPanelStoryArgs = {
  /** Whether the read found a Context Breakdown. */
  hasBreakdown: boolean;
  /** The selected Model's name beside the title. */
  modelName: string;
  /** The footprint of the prompt the next call will read. */
  usedTokens: number;
};

/**
 * The facts a story does not control.
 *
 * Compact reports through Actions: this file is about the body of the Popover,
 * not about the numbers around it.
 */
const panel = {
  compactDisabled: false,
  maxTokens: 100_000,
  onCompact: fn(),
};

/**
 * The box the body draws in.
 *
 * The body has no frame of its own: it fills the Popover that the Composer
 * opens. The frame copies that Popover's width, surface, and stack, so the
 * story shows the same measure, the same hairlines, and the same truncation.
 */
const PanelFrame = ({ children }: { readonly children: React.ReactNode }) => (
  <div className="flex w-[22rem] flex-col gap-2.5 rounded-lg border border-border bg-popover p-4 text-popover-foreground text-sm shadow-sm">
    {children}
  </div>
);

const meta = {
  title: "Blocks/ContextOccupancy",
  args: {
    hasBreakdown: true,
    modelName: "DeepSeek V4",
    usedTokens: 40_000,
  },
  argTypes: { hasBreakdown: { control: "boolean" } },
  parameters: { layout: "fullscreen" },
  render: (args) => (
    <div className="p-6">
      <PanelFrame>
        <ContextOccupancyPanel
          {...panel}
          breakdown={args.hasBreakdown ? breakdown : null}
          modelName={args.modelName}
          usedTokens={args.usedTokens}
        />
      </PanelFrame>
    </div>
  ),
} satisfies Meta<ContextPanelStoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

/**
 * The read found a Context Breakdown: the grid, the selected category, and one
 * row per category.
 *
 * The Composer opens this body through its own Popover, which no story can
 * reach without a session. Here it is drawn with the value that body takes.
 */
export const WithBreakdown: Story = {};

/**
 * The read found nothing: the share stays and the grid is absent.
 *
 * The window still has a footprint, so the panel draws what it can without a
 * breakdown instead of hiding. A caller of the Composer cannot reach this
 * state: there, an absent value means "read it now".
 */
export const NoBreakdown: Story = { args: { hasBreakdown: false } };
