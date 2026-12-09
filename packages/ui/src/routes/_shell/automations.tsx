import { createFileRoute } from "@tanstack/react-router";
import { AutomationsPage } from "@workspace/ui/blocks/automations/automations-page";
import { HIDES_SESSION } from "@workspace/ui/lib/route-static-data";

/**
 * The Automations page.
 *
 * It takes the main pane and leaves the sidebar in place: a reader opens a
 * session from the list beside it, and the active session stays mounted behind
 * the page. That is why this route hides the session instead of covering it with
 * an overlay.
 *
 * `automationId` is a focus, not a second screen: the folder menu sends it, and
 * the page marks the row it names.
 */
export const Route = createFileRoute("/_shell/automations")({
  staticData: HIDES_SESSION,
  validateSearch: (
    search: Record<string, unknown>
  ): { automationId?: string } =>
    typeof search.automationId === "string"
      ? { automationId: search.automationId }
      : {},
  component: AutomationsPage,
});
