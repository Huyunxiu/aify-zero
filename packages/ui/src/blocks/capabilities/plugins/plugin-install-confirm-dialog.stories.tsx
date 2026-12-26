import type { Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fn } from "storybook/test";

import { PluginInstallConfirmDialog } from "./plugin-install-confirm-dialog";
import type { InstallPlanPreview } from "./plugin-queries";

const previewWithDependencies: InstallPlanPreview = {
  rootCanonicalId: "@official/github-suite",
  nodes: [
    {
      canonicalId: "@official/github-suite",
      name: "github-suite",
      kind: "plugin",
      action: "install",
      installedBy: "operator",
      pin: { version: "1.4.0", integrity: "sha256:abc123" },
      dependencies: ["@mcp/linear"],
      skills: ["pr-review"],
      mcpServers: [
        {
          serverKey: "github",
          runtimeName: "github-suite-github",
          transportType: "http",
          url: "https://api.githubcopilot.com/mcp",
        },
      ],
      hooks: [
        {
          event: "PreToolUse",
          id: "branch-guard",
          command: "node ./hooks/branch-guard.mjs",
          onError: "deny",
        },
      ],
      requiredConfigKeys: ["GITHUB_TOKEN"],
    },
    {
      canonicalId: "@mcp/linear",
      name: "linear",
      kind: "mcp-server",
      action: "reuse",
      installedBy: "dependency",
      existingInstallId: "inst-linear",
      pin: { version: "0.9.1" },
      dependencies: [],
      skills: [],
      mcpServers: [],
      hooks: [],
      requiredConfigKeys: [],
    },
  ],
  aggregated: {
    skills: ["pr-review"],
    mcpServers: [
      {
        canonicalId: "@official/github-suite",
        serverKey: "github",
        runtimeName: "github-suite-github",
        transportType: "http",
        url: "https://api.githubcopilot.com/mcp",
      },
    ],
    hooks: [
      {
        canonicalId: "@official/github-suite",
        event: "PreToolUse",
        id: "branch-guard",
        command: "node ./hooks/branch-guard.mjs",
        onError: "deny",
      },
    ],
    requiredConfigKeys: [
      { canonicalId: "@official/github-suite", key: "GITHUB_TOKEN" },
    ],
  },
};

const meta = {
  title: "Blocks/Capabilities/Plugin install confirm dialog",
  component: PluginInstallConfirmDialog,
  decorators: [
    (Story) => (
      <QueryClientProvider client={new QueryClient()}>
        <Story />
      </QueryClientProvider>
    ),
  ],
  args: {
    open: true,
    item: { canonicalId: "@official/github-suite", kind: "plugin" },
    displayName: "GitHub Suite",
    preview: previewWithDependencies,
    bots: [
      { id: "default", name: "Aify" },
      { id: "bot-review", name: "Review Bot" },
    ],
    onOpenChange: fn(),
    onInstalled: fn(),
  },
} satisfies Meta<typeof PluginInstallConfirmDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

export const WithDependenciesAndGuardHook: Story = {};
