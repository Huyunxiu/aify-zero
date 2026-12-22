import { createFileRoute } from "@tanstack/react-router";
import { CapabilitiesLayout } from "@workspace/ui/blocks/capabilities/capabilities-layout";
import { Island, IslandGroup } from "@workspace/ui/blocks/island";
import { HIDES_SESSION } from "@workspace/ui/lib/route-static-data";

/**
 * The Capabilities Page in the main pane.
 *
 * Keeps the sidebar visible and hides the active Session Host without
 * unmounting it, matching the Automations screen.
 */
const CapabilitiesRoute = () => (
  <IslandGroup orientation="horizontal">
    <Island defaultSize="100%">
      <CapabilitiesLayout />
    </Island>
  </IslandGroup>
);

export const Route = createFileRoute("/_shell/capabilities")({
  staticData: HIDES_SESSION,
  component: CapabilitiesRoute,
});
