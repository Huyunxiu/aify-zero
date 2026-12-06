import { useMatchRoute } from "@tanstack/react-router";
import { NavBots } from "@workspace/ui/blocks/nav-bots";
import { NavBottom } from "@workspace/ui/blocks/nav-bottom";
import { NavProjects } from "@workspace/ui/blocks/nav-projects";
import { NewSessionRow } from "@workspace/ui/blocks/new-session-row";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
} from "@workspace/ui/components/sidebar";
import { useNewSession } from "@workspace/ui/hooks/use-new-session";
import { useNewSessionShortcut } from "@workspace/ui/hooks/use-new-session-shortcut";
import { NEW_SESSION_SHORTCUT_AVAILABLE } from "@workspace/ui/lib/shortcut";
import * as React from "react";

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const matchRoute = useMatchRoute();
  const createSession = useNewSession();
  useNewSessionShortcut(createSession, NEW_SESSION_SHORTCUT_AVAILABLE);

  return (
    <Sidebar variant="sidebar" {...props}>
      <SidebarHeader className="select-none py-0 mb-4">
        <SidebarMenu>
          <NewSessionRow
            isActive={Boolean(matchRoute({ to: "/sessions" }))}
            onCreate={createSession}
            shortcutAvailable={NEW_SESSION_SHORTCUT_AVAILABLE}
          />
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent className="select-none">
        <NavBots />
        <NavProjects />
      </SidebarContent>
      <SidebarFooter className="select-none">
        <NavBottom />
      </SidebarFooter>
    </Sidebar>
  );
}
