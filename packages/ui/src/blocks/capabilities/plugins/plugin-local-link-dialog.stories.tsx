import type { Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fn } from "storybook/test";

import { PluginLocalLinkDialog } from "./plugin-local-link-dialog";

const meta = {
  title: "Blocks/Capabilities/Plugin local link dialog",
  component: PluginLocalLinkDialog,
  decorators: [
    (Story) => (
      <QueryClientProvider client={new QueryClient()}>
        <Story />
      </QueryClientProvider>
    ),
  ],
  args: {
    open: true,
    onOpenChange: fn(),
    onLinked: fn(),
  },
} satisfies Meta<typeof PluginLocalLinkDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};
