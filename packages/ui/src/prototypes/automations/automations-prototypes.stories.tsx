import type { Meta, StoryObj } from "@storybook/react-vite";

import { AutomationsPrototype } from "./automation-prototypes";

// These four pages are layout references for other pages.
// Keep this story unless the operator explicitly asks to remove it.

const meta = {
  title: "Prototypes/Automations",
  component: AutomationsPrototype,
  parameters: {
    controls: { disable: true },
    layout: "fullscreen",
  },
} satisfies Meta<typeof AutomationsPrototype>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Ledger: Story = {
  name: "Cards",
};

export const List: Story = {
  args: {
    layout: "list",
  },
};

export const Table: Story = {
  name: "Data table",
  args: {
    layout: "table",
  },
};

export const FlatTable: Story = {
  name: "Table",
  args: {
    layout: "flat",
  },
};
