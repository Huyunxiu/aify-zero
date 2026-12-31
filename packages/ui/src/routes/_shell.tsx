import {
  createFileRoute,
  Outlet,
  useRouterState,
} from "@tanstack/react-router";
import { SessionHost } from "@workspace/ui/blocks/session/session-host";
import { AppSidebar } from "@workspace/ui/blocks/sidebar/app-sidebar";
import {
  SidebarInset,
  SidebarProvider,
} from "@workspace/ui/components/sidebar";
import {
  isCoveringMatch,
  isHidingMatch,
} from "@workspace/ui/lib/route-static-data";

/**
 * The shell of the session area.
 *
 * The session stands outside the outlet, so a route below can cover it or take
 * the pane from it without unmounting it. A route says which one it does with
 * `staticData`, and the shell asks that question instead of recognising
 * addresses.
 *
 * A covering route leaves the session in place, inert, behind the overlay. A
 * hiding route keeps it mounted and invisible: the page beside it is a screen of
 * its own, and the stream keeps running while the reader is there.
 */
const Shell = () => {
  const covered = useRouterState({
    select: (state) => state.matches.some(isCoveringMatch),
  });
  const hidden = useRouterState({
    select: (state) => state.matches.some(isHidingMatch),
  });

  // The host keeps what it showed last when it is not the screen: `hidden` takes
  // the place of `covered` for that decision, so the session is never unmounted.
  const outOfView = covered || hidden;

  return (
    <SidebarProvider className="h-svh">
      <AppSidebar />
      <SidebarInset
        className="min-h-0 overflow-hidden bg-transparent"
        data-page-transition="main-pane"
      >
        <div className={hidden ? "hidden" : "min-h-0 flex-1"} inert={outOfView}>
          <SessionHost covered={outOfView} />
        </div>
        <Outlet />
      </SidebarInset>
    </SidebarProvider>
  );
};

export const Route = createFileRoute("/_shell")({
  component: Shell,
});
