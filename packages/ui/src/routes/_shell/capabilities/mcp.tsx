import { createFileRoute } from "@tanstack/react-router";
import { CapabilitiesMcpSection } from "@workspace/ui/blocks/capabilities/capabilities-mcp-section";
import { CapabilitiesPage } from "@workspace/ui/blocks/capabilities/capabilities-page";

const CapabilitiesMcpRoute = () => (
  <CapabilitiesPage>
    <CapabilitiesMcpSection />
  </CapabilitiesPage>
);

export const Route = createFileRoute("/_shell/capabilities/mcp")({
  component: CapabilitiesMcpRoute,
});
