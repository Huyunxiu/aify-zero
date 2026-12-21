import type { IconComponent } from "@workspace/ui/icons";
import { PlugIcon, SparklesIcon } from "@workspace/ui/icons";

export type CapabilitySectionId = "skills" | "mcp";

export type CapabilitySection = {
  readonly id: CapabilitySectionId;
  readonly icon: IconComponent;
  readonly titleKey:
    | "capabilities.sections.skills"
    | "capabilities.sections.mcp";
  readonly to: "/capabilities/skills" | "/capabilities/mcp";
};

/**
 * Declarative registry of sections on the Capabilities Page.
 *
 * Future capability kinds (such as Agent Plugins or App Plugins) register an
 * entry here without rewriting the page shell or existing section code.
 */
export const CAPABILITY_SECTIONS: readonly CapabilitySection[] = [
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
