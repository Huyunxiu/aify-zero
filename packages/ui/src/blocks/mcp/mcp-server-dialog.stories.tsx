import type { Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fn } from "storybook/test";

import { McpServerDeleteDialog, McpServerDialog } from "./mcp-server-dialog";
import type { McpServerRow } from "./mcp-server-dialog";

const docsServer: McpServerRow = {
  id: "global-docs",
  name: "docs",
  enabled: true,
  autoApprove: false,
  transport: {
    type: "http",
    url: "https://docs.example.com/mcp",
    headers: {},
  },
};

const meta = {
  title: "Blocks/MCP/Server dialog",
  component: McpServerDialog,
  decorators: [
    (Story) => (
      <QueryClientProvider client={new QueryClient()}>
        <Story />
      </QueryClientProvider>
    ),
  ],
  args: {
    open: true,
    editingServer: null,
    servers: [],
    onOpenChange: fn(),
    onSaveServers: fn(() => Promise.resolve()),
    onTestServer: fn(() => Promise.resolve({ ok: true, toolCount: 4 })),
  },
} satisfies Meta<typeof McpServerDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Create: Story = {};

export const Edit: Story = {
  args: {
    editingServer: docsServer,
    servers: [docsServer],
  },
};

export const DeleteConfirmation: Story = {
  render: () => (
    <McpServerDeleteDialog
      isSaving={false}
      onConfirm={fn()}
      onOpenChange={fn()}
      open
      serverName="docs"
    />
  ),
};
