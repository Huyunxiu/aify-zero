import { createFileRoute } from "@tanstack/react-router";
import { CapabilitiesMcpSection } from "@workspace/ui/blocks/capabilities/capabilities-mcp-section";

export const Route = createFileRoute("/_shell/capabilities/mcp")({
  component: CapabilitiesMcpSection,
});
