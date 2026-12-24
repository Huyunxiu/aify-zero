import { createFileRoute, Outlet } from "@tanstack/react-router";
import { HIDES_SESSION } from "@workspace/ui/lib/route-static-data";

/**
 * The Automations address space.
 *
 * The overview, one Automation, and the New Automation page are separate pages
 * in the main pane. All three keep the Session Host mounted but out of view.
 */
const AutomationsLayout = () => <Outlet />;

export const Route = createFileRoute("/_shell/automations")({
  component: AutomationsLayout,
  staticData: HIDES_SESSION,
});
