import type { Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fn } from "storybook/test";

import type { WorkspaceTrustStatus } from "./plugin-queries";
import { WorkspaceTrustDialog } from "./workspace-trust-dialog";

const staleTrust: WorkspaceTrustStatus = {
  projectId: "proj-aify",
  primaryDir: "/Users/example/code/aify-zero",
  hasManifest: true,
  requiresTrust: true,
  state: "trusted",
  effectiveState: "stale-fingerprint",
  currentFingerprint: "dir-sha256:9f8e7d6c5b4a3210",
  approvedFingerprint: "dir-sha256:1122334455667788",
  summary: {
    externalItems: [
      {
        canonicalId: "@acme/github-suite",
        version: "^1.4.0",
        installed: false,
        globallyDisabled: false,
      },
    ],
    repoLocalPlugins: [
      {
        relativePath: "./.aify-zero/plugins/repo-lint",
        canonicalId: "repo:./.aify-zero/plugins/repo-lint",
        name: "repo-lint",
        dirDigest: "dir-sha256:aa11bb22cc33dd44",
      },
    ],
    customRegistries: [
      {
        namespace: "@team",
        url: "https://plugins.team.internal/registry.json",
        host: "plugins.team.internal",
        accepted: true,
      },
    ],
    configOverrides: [
      {
        canonicalId: "@acme/github-suite",
        key: "apiBaseUrl",
        isUrlField: true,
        ignoredSecret: false,
      },
      {
        canonicalId: "@acme/github-suite",
        key: "GITHUB_TOKEN",
        isUrlField: false,
        ignoredSecret: true,
      },
    ],
    warnings: [
      'Ignored Managed Secret key "GITHUB_TOKEN" declared in .aify-zero/plugins.json.',
    ],
  },
};

const meta = {
  title: "Blocks/Capabilities/Workspace trust dialog",
  component: WorkspaceTrustDialog,
  decorators: [
    (Story) => (
      <QueryClientProvider client={new QueryClient()}>
        <Story />
      </QueryClientProvider>
    ),
  ],
  args: {
    open: true,
    projectName: "aify-zero",
    trust: staleTrust,
    onOpenChange: fn(),
  },
} satisfies Meta<typeof WorkspaceTrustDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

export const StaleFingerprintReview: Story = {};
