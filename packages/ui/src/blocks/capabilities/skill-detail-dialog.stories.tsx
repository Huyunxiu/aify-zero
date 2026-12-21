import type { Meta, StoryObj } from "@storybook/react-vite";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { fn } from "storybook/test";

import { SkillDetailDialog } from "./skill-detail-dialog";

const bots = [
  {
    id: DEFAULT_BOT_ID,
    isDefault: true,
    name: "Aify",
    avatarPath: null,
    skills: { globalMode: "all" as const, globalNames: [] },
    mcp: { globalMode: "all" as const, globalServerIds: [] },
  },
  {
    id: "bot-review",
    isDefault: false,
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

/** A host global Skill with path actions, Bot assignment, and SKILL.md body. */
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
      metadata: {},
    },
  },
};

/** A Built-in Skill that is currently overridden by a host global copy. */
export const BuiltinOverridden: Story = {
  args: {
    skill: {
      name: "artifact-html",
      description: "Build interactive HTML Artifacts without a bundler.",
      content: "# Artifact HTML\n\nUse locally hosted @ui-sdk/web components.",
      location: "builtin://artifact-html/SKILL.md",
      dirPath: "builtin://artifact-html",
      origin: { kind: "builtin" },
      enabled: true,
      toggleable: false,
      overriddenBy: { kind: "host", dir: ".agents" },
      metadata: {},
    },
  },
};
