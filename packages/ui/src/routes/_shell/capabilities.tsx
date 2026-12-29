import { createFileRoute, Outlet } from "@tanstack/react-router";
import { HIDES_SESSION } from "@workspace/ui/lib/route-static-data";

/**
 * The Capabilities address space.
 *
 * Each section page owns its chrome, and the section tools open their own
 * top-level pages below this route. All of them keep the Session Host mounted
 * but out of view.
 */
const CapabilitiesRoute = () => <Outlet />;

export const Route = createFileRoute("/_shell/capabilities")({
  component: CapabilitiesRoute,
  staticData: HIDES_SESSION,
});
