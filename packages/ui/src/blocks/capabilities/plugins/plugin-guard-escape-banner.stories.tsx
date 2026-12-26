import type { Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { PluginGuardEscapeBanner } from "./plugin-guard-escape-banner";

const meta = {
  title: "Blocks/Capabilities/Plugin guard escape banner",
  component: PluginGuardEscapeBanner,
  decorators: [
    (Story) => (
      <QueryClientProvider client={new QueryClient()}>
        <Story />
      </QueryClientProvider>
    ),
  ],
  args: {
    failure: {
      kind: "guard-hook-error",
      canonicalId: "@acme/github-suite",
      pluginName: "github-suite",
      hookKey: "hook:branch-guard",
      hookId: "branch-guard",
      reason: "Fail-closed PreToolUse hook exited with code 1.",
      stderrExcerpt: "Error: unexpected EOF parsing policy.json",
      actions: ["rollback", "disable-hook", "disable-all-hooks"],
    },
  },
} satisfies Meta<typeof PluginGuardEscapeBanner>;

export default meta;

type Story = StoryObj<typeof meta>;

export const GuardHookFailure: Story = {};
