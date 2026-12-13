import type { Meta, StoryObj } from "@storybook/react-vite";

import { metrics } from "../../.storybook/fixtures/session";
import { SessionPerformancePanel } from "./session-performance";

/** What a story controls. */
type SessionPerformanceStoryArgs = {
  /** Whether the branch reported an output speed. */
  hasSpeed: boolean;
  /** The selected Model's name in the header. */
  modelName: string;
};

/**
 * The box the body draws in.
 *
 * The body has no frame of its own: it fills the Popover that the Composer
 * opens. The frame copies that Popover's width, surface, and stack, so the
 * story shows the same measure and the same hairlines.
 */
const PanelFrame = ({ children }: { readonly children: React.ReactNode }) => (
  <div className="flex w-[22rem] flex-col gap-2.5 rounded-lg bg-popover p-4 text-popover-foreground text-sm shadow-sm">
    {children}
  </div>
);

const meta = {
  title: "Blocks/SessionPerformance",
  args: { hasSpeed: true, modelName: "DeepSeek V4" },
  argTypes: { hasSpeed: { control: "boolean" } },
  parameters: { layout: "fullscreen" },
  render: (args) => (
    <div className="p-6">
      <PanelFrame>
        <SessionPerformancePanel
          metrics={
            args.hasSpeed
              ? metrics
              : { ...metrics, outputTokensPerSecond: undefined }
          }
          modelName={args.modelName}
        />
      </PanelFrame>
    </div>
  ),
} satisfies Meta<SessionPerformanceStoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

/** The branch reported a speed: the rate row is drawn. */
export const WithSpeed: Story = {};

/** The branch reported no speed: the rate row is absent. */
export const NoSpeed: Story = { args: { hasSpeed: false } };
