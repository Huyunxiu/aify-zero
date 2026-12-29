import { createFileRoute } from "@tanstack/react-router";
import { CapabilitiesPage } from "@workspace/ui/blocks/capabilities/capabilities-page";
import { CapabilitiesPluginsSection } from "@workspace/ui/blocks/capabilities/plugins/capabilities-plugins-section";

const CapabilitiesPluginsRoute = () => (
  <CapabilitiesPage>
    <CapabilitiesPluginsSection />
  </CapabilitiesPage>
);

export const Route = createFileRoute("/_shell/capabilities/plugins/")({
  component: CapabilitiesPluginsRoute,
});
