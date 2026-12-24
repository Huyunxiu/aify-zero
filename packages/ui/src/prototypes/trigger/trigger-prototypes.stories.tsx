import type { Meta, StoryObj } from "@storybook/react-vite";

import { TriggerPrototype } from "./trigger-prototypes";

const meta = {
  component: TriggerPrototype,
  parameters: {
    controls: { disable: true },
    layout: "fullscreen",
  },
  title: "Prototypes/Trigger",
} satisfies Meta<typeof TriggerPrototype>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Variants: Story = {};
