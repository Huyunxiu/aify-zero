import { createFileRoute } from "@tanstack/react-router";
import { AutomationsPage } from "@workspace/ui/blocks/automations/automations-page";
import { Island, IslandGroup } from "@workspace/ui/blocks/island";

/**
 * The Automations overview in the main pane.
 *
 * The sidebar stays beside it, and the Session Host stays hidden behind it.
 */
const AutomationsIndexRoute = () => (
  <IslandGroup orientation="horizontal">
    <Island defaultSize="100%">
      <AutomationsPage />
    </Island>
  </IslandGroup>
);

export const Route = createFileRoute("/_shell/automations/")({
  component: AutomationsIndexRoute,
  validateSearch: (
    search: Record<string, unknown>
  ): { automationId?: string } =>
    typeof search.automationId === "string"
      ? { automationId: search.automationId }
      : {},
});
