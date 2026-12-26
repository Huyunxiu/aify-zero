import type { Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fn } from "storybook/test";

import { PluginRegistryDialog } from "./plugin-registry-dialog";

function makeClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(["plugin-registries"], {
    items: [
      {
        sourceId: "src-skills",
        namespace: "@skills",
        displayName: "Standard Skills",
        adapterKind: "skill-source",
        url: "https://skills.sh",
        enabled: true,
        builtinPreset: true,
        authHeaderNames: [],
        hasAuthHeaders: false,
        config: {},
        createdAt: 0,
        updatedAt: 0,
      },
      {
        sourceId: "src-acme",
        namespace: "@acme",
        displayName: "Acme Store",
        adapterKind: "aify-json",
        url: "https://acme.example.com/registry.json",
        enabled: true,
        builtinPreset: false,
        authHeaderNames: [],
        hasAuthHeaders: false,
        config: {},
        createdAt: 0,
        updatedAt: 0,
      },
    ],
  });
  client.setQueryData(["plugin-registry-discover", "all", "all", ""], {
    pages: [
      {
        sourceNamespace: "@acme",
        adapterKind: "aify-json",
        items: [
          {
            canonicalId: "@acme/github-suite",
            namespace: "@acme",
            name: "github-suite",
            displayName: "GitHub Suite",
            description: "PR review skills, MCP server, and branch guard hook.",
            kind: "plugin",
            latestVersion: "1.4.0",
            locator: "https://acme.example.com/r/github-suite.json",
          },
          {
            canonicalId: "@mcp/linear",
            namespace: "@mcp",
            name: "linear",
            displayName: "Linear MCP",
            description: "Official Linear MCP Server.",
            kind: "mcp-server",
            latestVersion: "0.9.1",
            locator: "linear",
            distributions: [
              {
                id: "remote-http",
                type: "remote",
                recommended: true,
                supported: true,
                transportType: "streamable-http",
                url: "https://mcp.linear.app/mcp",
              },
              {
                id: "cargo-bin",
                type: "cargo",
                recommended: false,
                supported: false,
                unavailableReason: "cargo runtime unavailable",
              },
            ],
          },
        ],
      },
    ],
  });
  return client;
}

const meta = {
  title: "Blocks/Capabilities/Plugin registry dialog",
  component: PluginRegistryDialog,
  decorators: [
    (Story) => (
      <QueryClientProvider client={makeClient()}>
        <Story />
      </QueryClientProvider>
    ),
  ],
  args: {
    open: true,
    installedCanonicalIds: new Set<string>(),
    onOpenChange: fn(),
    onRequestInstall: fn(),
  },
} satisfies Meta<typeof PluginRegistryDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

export const BrowseStore: Story = {};
