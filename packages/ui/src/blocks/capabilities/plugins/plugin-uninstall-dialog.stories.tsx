import type { Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fn } from "storybook/test";

import type { PluginOverviewItem } from "./plugin-queries";
import { PluginUninstallDialog } from "./plugin-uninstall-dialog";

const samplePlugin: PluginOverviewItem = {
  record: {
    installId: "inst-gh",
    canonicalId: "@acme/github-suite",
    kind: "plugin",
    format: "aify-native",
    source: {
      kind: "registry",
      locator: "https://acme.example.com/r/github-suite.json",
      registryNamespace: "@acme",
    },
    pin: { version: "1.4.0", integrity: "sha256:abc123" },
    activeRevision: "rev-140",
    previousRevision: "rev-130",
    installMode: "managed-copy",
    localPath: null,
    runtimeName: null,
    enabled: true,
    defaultForAllBots: true,
    disabledComponents: [],
    installedBy: "operator",
    dependents: [],
    status: "active",
    errorSummary: null,
    installedAt: 0,
    updatedAt: 0,
  },
  dataDir: "/Users/example/.aify-zero/plugin-data/inst-gh",
  manifest: {
    manifestVersion: 1,
    name: "github-suite",
    version: "1.4.0",
    displayName: "GitHub Suite",
  },
  skills: [],
  mcpServers: [],
  hooks: [],
  hookCount: 0,
  warnings: [],
  componentDiagnostics: [],
};

function makeClient(blocked: boolean) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(
    ["plugin-uninstall-preview", samplePlugin.record.installId],
    {
      installId: samplePlugin.record.installId,
      canonicalId: samplePlugin.record.canonicalId,
      blockedBy: blocked
        ? [{ installId: "inst-meta", canonicalId: "@acme/eng-pack" }]
        : [],
      cleanupCandidates: blocked
        ? []
        : [
            {
              installId: "inst-dep-1",
              canonicalId: "@mcp/linear",
              kind: "mcp-server",
            },
          ],
    }
  );
  return client;
}

const meta = {
  title: "Blocks/Capabilities/Plugin uninstall dialog",
  component: PluginUninstallDialog,
  args: {
    open: true,
    plugin: samplePlugin,
    onOpenChange: fn(),
    onUninstalled: fn(),
  },
} satisfies Meta<typeof PluginUninstallDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

export const WithOrphanDependencyCleanup: Story = {
  decorators: [
    (Story) => (
      <QueryClientProvider client={makeClient(false)}>
        <Story />
      </QueryClientProvider>
    ),
  ],
};

export const BlockedByDependent: Story = {
  decorators: [
    (Story) => (
      <QueryClientProvider client={makeClient(true)}>
        <Story />
      </QueryClientProvider>
    ),
  ],
};
