import type { Meta, StoryObj } from "@storybook/react-vite";
import type { AgentAssistantTurn, AgentToolSet } from "@workspace/agent-client";

import { metrics } from "../../../.storybook/fixtures/session";
import { SessionStatisticsPanel } from "./session-statistics";

/** What a story controls. */
type SessionStatisticsStoryArgs = {
  /** Whether the branch reported an output speed. */
  hasSpeed: boolean;
  /** The selected Model's name in the header. */
  modelName: string;
};

/** The input tokens of one story turn. */
const INPUT_TOKENS = 10_000;

/** The output speed and cached input of each story turn, oldest first. */
const TURN_READINGS = [
  { cacheRead: 4000, rate: 18 },
  { cacheRead: 6000, rate: 34 },
  { cacheRead: 7400, rate: 22 },
  { cacheRead: 8200, rate: 41 },
  { cacheRead: 8700, rate: 28 },
  { cacheRead: 9000, rate: 36 },
  { cacheRead: 9200, rate: 24 },
  { cacheRead: 9300, rate: 25 },
];

/** Settled turns that each reported a speed and a cache read. */
const throughputTurns = TURN_READINGS.map(
  ({ cacheRead, rate }, index): AgentAssistantTurn<AgentToolSet> => ({
    content: [],
    createdAt: index,
    id: `turn-${index}`,
    performance: {
      durationMs: 1200,
      model: "DeepSeek V4",
      modelTimeMs: 1000,
      outputTokensPerSecond: rate,
      stepCount: 1,
      timeToFirstOutputMs: 300,
      toolTimeMs: 200,
    },
    status: "done",
    type: "assistant",
    usage: {
      inputTokenDetails: {
        cacheReadTokens: cacheRead,
        cacheWriteTokens: 0,
        noCacheTokens: INPUT_TOKENS - cacheRead,
      },
      inputTokens: INPUT_TOKENS,
      outputTokenDetails: { reasoningTokens: 0, textTokens: 100 },
      outputTokens: 100,
      totalTokens: INPUT_TOKENS + 100,
    },
  })
);

/**
 * The box the body draws in.
 *
 * The body has no frame of its own: it fills the Popover that the Composer
 * opens. The frame copies that Popover's width, surface, and stack, so the
 * story shows the same measure and the same hairlines.
 */
const PanelFrame = ({ children }: { readonly children: React.ReactNode }) => (
  <div className="flex w-[22rem] flex-col gap-2.5 rounded-lg border border-border bg-popover p-4 text-popover-foreground text-sm shadow-sm">
    {children}
  </div>
);

const meta = {
  title: "Blocks/SessionStatistics",
  args: { hasSpeed: true, modelName: "DeepSeek V4" },
  argTypes: { hasSpeed: { control: "boolean" } },
  parameters: { layout: "fullscreen" },
  render: (args) => (
    <div className="p-6">
      <PanelFrame>
        <SessionStatisticsPanel
          metrics={
            args.hasSpeed
              ? metrics
              : { ...metrics, outputTokensPerSecond: undefined }
          }
          modelName={args.modelName}
          turns={args.hasSpeed ? throughputTurns : undefined}
        />
      </PanelFrame>
    </div>
  ),
} satisfies Meta<SessionStatisticsStoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

/** The branch reported a speed: the speed rows and the chart are drawn. */
export const WithSpeed: Story = {};

/** The branch reported no speed: the speed rows and the chart are absent. */
export const NoSpeed: Story = { args: { hasSpeed: false } };
