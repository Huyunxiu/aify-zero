import type { Meta, StoryObj } from "@storybook/react-vite";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { fn } from "storybook/test";

import { SkillDetailDialog } from "./skill-detail-dialog";

const bots = [
  {
    id: DEFAULT_BOT_ID,
    name: "Aify",
    avatarPath: null,
    skills: { globalMode: "all" as const, globalNames: [] },
    mcp: { globalMode: "all" as const, globalServerIds: [] },
  },
  {
    id: "bot-review",
    name: "Review Bot",
    avatarPath: null,
    skills: { globalMode: "selected" as const, globalNames: ["tdd"] },
    mcp: { globalMode: "selected" as const, globalServerIds: [] },
  },
];

const meta = {
  title: "Blocks/Skill detail dialog",
  component: SkillDetailDialog,
  args: {
    bots,
    onOpenChange: fn(),
    onToggleBot: fn(),
    onToggleEnabled: fn(),
  },
} satisfies Meta<typeof SkillDetailDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

export const HostGlobal: Story = {
  args: {
    skill: {
      name: "tdd",
      description: "Test-driven development loop for small behavioral slices.",
      content: "# TDD\n\nWrite one failing test, make it pass, then refactor.",
      location: "/Users/example/.agents/skills/tdd/SKILL.md",
      dirPath: "/Users/example/.agents/skills/tdd",
      origin: { kind: "host", dir: ".agents" },
      enabled: true,
      toggleable: true,
    },
  },
};

export const BuiltinOverridden: Story = {
  args: {
    skill: {
      name: "artifacts",
      description: "Build interactive React and HTML Artifacts.",
      content: "# Interactive Artifacts\n\nUse `@aify/artifacts`.",
      location: "plugin://@aify/artifacts/skills/artifacts/SKILL.md",
      dirPath: "plugin://@aify/artifacts/skills/artifacts",
      origin: { kind: "builtin" },
      enabled: true,
      toggleable: false,
      overriddenBy: { kind: "host", dir: ".agents" },
    },
  },
};
