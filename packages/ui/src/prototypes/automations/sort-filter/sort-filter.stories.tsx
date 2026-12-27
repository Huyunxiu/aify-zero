import type { Meta, StoryObj } from "@storybook/react-vite";

import { SortFilterPrototype } from "./sort-filter-prototypes";

const meta = {
  title: "Prototypes/Automations Sort and Filter",
  component: SortFilterPrototype,
  parameters: {
    controls: { disable: true },
    layout: "fullscreen",
  },
} satisfies Meta<typeof SortFilterPrototype>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Variants: Story = {};
