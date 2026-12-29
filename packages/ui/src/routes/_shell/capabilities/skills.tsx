import { createFileRoute } from "@tanstack/react-router";
import { CapabilitiesPage } from "@workspace/ui/blocks/capabilities/capabilities-page";
import { CapabilitiesSkillsSection } from "@workspace/ui/blocks/capabilities/capabilities-skills-section";

const CapabilitiesSkillsRoute = () => (
  <CapabilitiesPage>
    <CapabilitiesSkillsSection />
  </CapabilitiesPage>
);

export const Route = createFileRoute("/_shell/capabilities/skills")({
  component: CapabilitiesSkillsRoute,
});
