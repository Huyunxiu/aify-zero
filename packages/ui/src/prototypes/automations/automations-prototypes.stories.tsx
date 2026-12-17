import type { Meta, StoryObj } from "@storybook/react-vite";

import { AutomationsPrototype } from "./automation-prototypes";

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

export const Workspace: Story = {
  name: "History: automation workspace",
  args: {
    variant: "workspace",
  },
};

export const Inline: Story = {
  name: "History: inline on the list",
  args: {
    variant: "inline",
  },
};

export const RunsFeed: Story = {
  name: "History: runs feed",
  args: {
    variant: "activity",
  },
};
