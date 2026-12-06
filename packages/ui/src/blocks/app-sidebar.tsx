import { useNavigate } from "@tanstack/react-router";
import { DEFAULT_BOT_ID, generateSessionId } from "@workspace/agent-client";
import { NavBots } from "@workspace/ui/blocks/nav-bots";
import { NavBottom } from "@workspace/ui/blocks/nav-bottom";
import { NavProjects } from "@workspace/ui/blocks/nav-projects";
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
  const navigate = useNavigate();
  const { t } = useTranslation();

  return (
    <Sidebar variant="sidebar" {...props}>
      <SidebarHeader className="select-none py-0 mb-4">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              onClick={() => {
                void navigate({
                  to: "/sessions/$sessionId",
                  params: { sessionId: generateSessionId() },
                  search: { botId: DEFAULT_BOT_ID },
                });
              }}
            >
              <PlusIcon />
              <span>{t("sessions.create")}</span>
              {/* The hint is decoration: hidden from the accessibility tree, so the row's name
                  stays `New Session`. */}
              <Kbd
                aria-hidden="true"
                className="ml-auto bg-neutral-0 opacity-0 shadow-2xs transition-opacity group-hover/menu-button:opacity-100"
              >
                ⌘ N
              </Kbd>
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
