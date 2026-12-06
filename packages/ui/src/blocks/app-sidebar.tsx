import { formatShortcut } from "@workspace/shared/shortcut";
import { NavBots } from "@workspace/ui/blocks/nav-bots";
import { NavBottom } from "@workspace/ui/blocks/nav-bottom";
import { NavProjects } from "@workspace/ui/blocks/nav-projects";
import { useShortcut } from "@workspace/ui/blocks/shortcuts/shortcut-context";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@workspace/ui/components/sidebar";
import { PlusIcon } from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { Kbd } from "../components/kbd";

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const { t } = useTranslation();
  const { bindingOf, newSession, platform } = useShortcut();
  const binding = bindingOf("new-session");

  return (
    <Sidebar variant="sidebar" {...props}>
      <SidebarHeader className="select-none py-0 mb-4">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton onClick={newSession}>
              <PlusIcon />
              <span>{t("sessions.create")}</span>
              {binding === null ? null : (
                <Kbd
                  aria-hidden
                  className="ml-auto bg-neutral-0 opacity-0 shadow-2xs transition-opacity group-hover/menu-button:opacity-100"
                >
                  {formatShortcut(binding, platform)}
                </Kbd>
              )}
            </SidebarMenuButton>
          </SidebarMenuItem>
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
