import { AutomationsButton } from "@workspace/ui/blocks/automations/automations-button";
import { CapabilitiesButton } from "@workspace/ui/blocks/capabilities/capabilities-button";
import { useShortcut } from "@workspace/ui/blocks/shortcuts/shortcut-context";
import { ShortcutHint } from "@workspace/ui/blocks/shortcuts/shortcut-hint";
import { NavAutomations } from "@workspace/ui/blocks/sidebar/nav-automations";
import { NavBots } from "@workspace/ui/blocks/sidebar/nav-bots";
import { NavBottom } from "@workspace/ui/blocks/sidebar/nav-bottom";
import type { SidebarSection } from "@workspace/ui/blocks/sidebar/nav-bottom";
import { NavPluginPages } from "@workspace/ui/blocks/sidebar/nav-plugin-pages";
import { NavProjects } from "@workspace/ui/blocks/sidebar/nav-projects";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@workspace/ui/components/sidebar";
import { PlusIcon } from "@workspace/ui/icons";
import * as React from "react";
import { useTranslation } from "react-i18next";

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const { t } = useTranslation();
  const { newSession } = useShortcut();
  const [activeSection, setActiveSection] =
    React.useState<SidebarSection>("bots");

  return (
    <Sidebar variant="sidebar" {...props}>
      <SidebarHeader className="select-none py-0 mb-4">
        <SidebarMenu className="gap-0.5">
          <SidebarMenuItem>
            <SidebarMenuButton onClick={newSession}>
              <PlusIcon />
              <span>{t("sessions.create")}</span>
              <ShortcutHint
                className="ml-auto opacity-0 transition-opacity group-hover/menu-button:opacity-100"
                id="new-session"
              />
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <AutomationsButton />
          </SidebarMenuItem>
          <SidebarMenuItem>
            <CapabilitiesButton />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent className="select-none">
        {activeSection === "bots" ? <NavBots /> : null}
        {activeSection === "projects" ? <NavProjects /> : null}
        {activeSection === "automations" ? <NavAutomations /> : null}
        <NavPluginPages />
      </SidebarContent>
      <SidebarFooter className="select-none pb-0">
        <NavBottom
          activeSection={activeSection}
          onSectionChange={setActiveSection}
        />
      </SidebarFooter>
    </Sidebar>
  );
}
