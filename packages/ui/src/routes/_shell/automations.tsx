import { createFileRoute } from "@tanstack/react-router";
import { AutomationsPage } from "@workspace/ui/blocks/automations/automations-page";
import { Island, IslandGroup } from "@workspace/ui/blocks/island";
import { HIDES_SESSION } from "@workspace/ui/lib/route-static-data";

/**
 * The Automations page, in the main pane.
 *
 * It takes the main pane and leaves the sidebar in place: a reader opens a
 * session from the list beside it, and the active session stays mounted behind
 * the page. That is why this route hides the session instead of covering it with
 * an overlay.
 *
 * The page sits in an Island: the same card as a session, and the same card the
 * Settings screens use. The sidebar around it belongs to the application, so the
 * card spans the whole screen that the route owns.
 *
 * `automationId` is a focus, not a second screen: the folder menu sends it, and
 * the page marks the row it names.
 */
const AutomationsRoute = () => (
  <IslandGroup orientation="horizontal">
    <Island defaultSize="100%">
      <AutomationsPage />
    </Island>
  </IslandGroup>
);

export const Route = createFileRoute("/_shell/automations")({
  staticData: HIDES_SESSION,
  validateSearch: (
    search: Record<string, unknown>
  ): { automationId?: string } =>
    typeof search.automationId === "string"
      ? { automationId: search.automationId }
      : {},
  component: AutomationsRoute,
});
