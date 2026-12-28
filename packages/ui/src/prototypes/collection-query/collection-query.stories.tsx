import type { Meta, StoryObj } from "@storybook/react-vite";

import { CollectionQueryPrototype } from "./prototypes";

const meta = {
  title: "Prototypes/Collection Filters and Sort",
  component: CollectionQueryPrototype,
  parameters: {
    controls: { disable: true },
    layout: "fullscreen",
  },
} satisfies Meta<typeof CollectionQueryPrototype>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Variants: Story = {};
