import type { Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fn } from "storybook/test";

import { PluginDrawer } from "./plugin-drawer";
import type { PluginOverviewItem } from "./plugin-queries";

const githubPlugin: PluginOverviewItem = {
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
    pin: { version: "1.4.0", integrity: "sha256:abc123def456" },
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
    description: "GitHub PR workflows, MCP server, and branch protection hook.",
  },
  skills: [
    {
      name: "pr-review",
      componentKey: "skill:pr-review",
      disabled: false,
      description: "Review pull requests with repository guidelines.",
      location: "/plugins/inst-gh/rev-140/skills/pr-review/SKILL.md",
    },
  ],
  mcpServers: [
    {
      serverId: "plugin:inst-gh:github",
      serverKey: "github",
      componentKey: "mcp:github",
      disabled: false,
      runtimeName: "github-suite-github",
      exposure: "deferred",
      recommendedExposure: "direct",
      transportType: "http",
    },
  ],
  hooks: [
    {
      event: "PreToolUse",
      hookKey: "hook:branch-guard",
      id: "branch-guard",
      command: "node ./hooks/branch-guard.mjs",
      scriptPath: "./hooks/branch-guard.mjs",
      onError: "deny",
      isFailClosedGuard: true,
      disabled: false,
    },
  ],
  hookCount: 1,
  warnings: [],
  componentDiagnostics: [],
};

function makeClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(
    [
      "plugin-config",
      githubPlugin.record.installId,
      "operator",
      "operator",
      "default",
      "proj-1",
    ],
    {
      canonicalId: githubPlugin.record.canonicalId,
      scope: "operator",
      scopeId: "operator",
      fields: [
        {
          key: "apiBaseUrl",
          spec: {
            type: "string",
            format: "url",
            title: "API Base URL",
            default: "https://api.github.com",
          },
          deprecated: false,
          effectiveValue: "https://api.github.com",
          valueOrigin: "default",
        },
        {
          key: "GITHUB_TOKEN",
          spec: {
            type: "string",
            secret: true,
            required: true,
            title: "GitHub Token",
          },
          deprecated: false,
          valueOrigin: "unset",
          secretStatus: {
            configured: true,
            mode: "encrypted",
            sourceScope: "operator",
          },
        },
      ],
      urlCircuitBreaker: {
        active: false,
        confirmed: false,
        overridingKeys: [],
      },
      componentHealth: [],
      warnings: [],
    }
  );
  return client;
}

const meta = {
  title: "Blocks/Capabilities/Plugin drawer",
  component: PluginDrawer,
  decorators: [
    (Story) => (
      <QueryClientProvider client={makeClient()}>
        <Story />
      </QueryClientProvider>
    ),
  ],
  args: {
    open: true,
    plugin: githubPlugin,
    bots: [
      { id: "default", name: "Aify" },
      { id: "bot-review", name: "Review Bot" },
    ],
    projects: [{ id: "proj-1", name: "aify-zero" }],
    globalDiagnostics: [],
    onOpenChange: fn(),
    onToggleEnabled: fn(),
    onReload: fn(),
    onRequestUpgrade: fn(),
    onRequestUninstall: fn(),
  },
} satisfies Meta<typeof PluginDrawer>;

export default meta;

type Story = StoryObj<typeof meta>;

export const ConfigTab: Story = {
  args: {
    initialTab: "config",
  },
};

export const ComponentsTab: Story = {
  args: {
    initialTab: "components",
  },
};

export const DiagnosticsTab: Story = {
  args: {
    initialTab: "diagnostics",
    globalDiagnostics: [
      {
        id: "diag-circuit-1",
        severity: "alert",
        code: "circuit-open",
        scope: "operator",
        title: 'MCP Server "github-suite-github" circuit breaker is open',
        message:
          "Failed 3 consecutive launches and is paused for this configuration fingerprint.",
        canonicalId: "@acme/github-suite",
        installId: "inst-gh",
        componentType: "mcp",
        componentKey: "mcp:github",
        actions: [
          {
            kind: "retry-mcp",
            label: 'Retry MCP Server "github-suite-github"',
            serverId: "plugin:inst-gh:github",
          },
          {
            kind: "rollback",
            label: "Rollback plugin",
            installId: "inst-gh",
            canonicalId: "@acme/github-suite",
          },
        ],
      },
    ],
  },
};
