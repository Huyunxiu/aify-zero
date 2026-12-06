import { useMatchRoute } from "@tanstack/react-router";
import { formatShortcut } from "@workspace/shared/shortcut";
import { useShortcut } from "@workspace/ui/blocks/shortcuts/shortcut-context";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@workspace/ui/components/sidebar";
import { Bolt } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Kbd } from "../components/kbd";

export function NavBottom() {
  const matchRoute = useMatchRoute();
  const { t } = useTranslation();
  const { bindingOf, openSettings, platform } = useShortcut();
  const binding = bindingOf("open-settings");

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          isActive={Boolean(matchRoute({ fuzzy: true, to: "/settings" }))}
          onClick={openSettings}
        >
          <Bolt strokeWidth={1.5} />
          <span>{t("settings.title")}</span>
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
  );
}
