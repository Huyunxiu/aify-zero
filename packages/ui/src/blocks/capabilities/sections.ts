import type { IconComponent } from "@workspace/ui/icons";
import { PlugIcon, PuzzleIcon, SparklesIcon } from "@workspace/ui/icons";

export type CapabilitySectionId = "plugins" | "skills" | "mcp";

export type CapabilitySection = {
  readonly id: CapabilitySectionId;
  readonly icon: IconComponent;
  readonly titleKey:
    | "capabilities.sections.plugins"
    | "capabilities.sections.skills"
    | "capabilities.sections.mcp";
  readonly to:
    | "/capabilities/plugins"
    | "/capabilities/skills"
    | "/capabilities/mcp";
};

/**
 * Declarative registry of sections on the Capabilities Page.
 *
 * Organizes shared capabilities by kind (`Plugins`, `Skills`, and `MCP Servers`)
 * while tagging each item with its four-value Capability Origin (ADR 0087).
 */
export const CAPABILITY_SECTIONS: readonly CapabilitySection[] = [
  {
    id: "plugins",
    icon: PuzzleIcon,
    titleKey: "capabilities.sections.plugins",
    to: "/capabilities/plugins",
  },
  {
    id: "skills",
    icon: SparklesIcon,
    titleKey: "capabilities.sections.skills",
    to: "/capabilities/skills",
  },
  {
    id: "mcp",
    icon: PlugIcon,
    titleKey: "capabilities.sections.mcp",
    to: "/capabilities/mcp",
  },
];

/** The section that owns the plain `/capabilities` address. */
export const DEFAULT_CAPABILITY_SECTION = CAPABILITY_SECTIONS[0]!.to;
