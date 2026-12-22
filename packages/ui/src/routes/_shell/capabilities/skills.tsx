import { createFileRoute } from "@tanstack/react-router";
import { CapabilitiesSkillsSection } from "@workspace/ui/blocks/capabilities/capabilities-skills-section";

export const Route = createFileRoute("/_shell/capabilities/skills")({
  component: CapabilitiesSkillsSection,
});
