import type { Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { fn } from "storybook/test";

import { AutomationDialog } from "./automation-dialog";

/**
 * The dialog reads three queries: the Bots, the Projects, and the settings.
 *
 * Seeding them keeps a story offline and renders the form a person sees — the surface
 * that no unit test and no browser case shows. A trigger reading a wire value instead of
 * its label is visible here and nowhere else.
 */
const seeded = (): QueryClient => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  client.setQueryData(["list_bots"], {
    bots: [
      { id: DEFAULT_BOT_ID, name: "Aify" },
      { id: "bot-review", name: "Review Bot" },
    ],
  });
  client.setQueryData(["list_projects"], {
    projects: [
      {
        id: "project-web",
        name: "Web",
        primaryDir: "/workspace/web",
        additionalDirs: [],
      },
    ],
  });
  client.setQueryData(["get_settings"], {
    timeZone: "Asia/Shanghai",
    providers: [
      {
        id: "fake",
        name: "Fake",
        active: true,
        models: [
          { id: "fake-fast", name: "fake-fast", active: true },
          { id: "fake-think", name: "fake-think", active: true },
        ],
      },
    ],
  });

  return client;
};

const meta = {
  title: "Blocks/Automation dialog",
  component: AutomationDialog,
  decorators: [
    (Story) => (
      <QueryClientProvider client={seeded()}>
        <Story />
      </QueryClientProvider>
    ),
  ],
  args: {
    open: true,
    automation: null,
    onOpenChange: fn(),
    onSaved: fn(),
  },
} satisfies Meta<typeof AutomationDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

/** A new Automation: every field at its default, which is what a person meets first. */
export const Empty: Story = {};

/** An existing Automation, so the form shows a filled row rather than placeholders. */
export const Filled: Story = {
  args: {
    automation: {
      id: "automation-1",
      name: "Nightly build check",
      prompt: "Check that the nightly build passed.",
      botId: "bot-review",
      projectId: "project-web",
      model: null,
      modelEffort: null,
      approvalPolicy: "edit",
      outputMode: "isolated",
      recurrence: { type: "daily", at: "09:00", timeZone: "Asia/Shanghai" },
      enabled: false,
      dueAt: Date.UTC(2026, 11, 9, 1, 0, 0),
      mergedSessionId: null,
      sourceSessionId: null,
      createdAt: Date.UTC(2026, 11, 1),
      updatedAt: Date.UTC(2026, 11, 8),
    },
  },
};
