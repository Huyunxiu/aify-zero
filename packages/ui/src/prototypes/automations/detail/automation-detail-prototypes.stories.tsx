import type { Meta, StoryObj } from "@storybook/react-vite";

import { AutomationDetailPrototypes } from "./automation-detail-prototypes";

const meta = {
  component: AutomationDetailPrototypes,
  globals: { language: "zh-CN" },
  parameters: {
    controls: { disable: true },
    layout: "fullscreen",
  },
  title: "Prototypes/Automation detail",
} satisfies Meta<typeof AutomationDetailPrototypes>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Press 1, 2, 3 or the arrows to compare Drill, Split, and Tabs. */
export const Picker: Story = {};
