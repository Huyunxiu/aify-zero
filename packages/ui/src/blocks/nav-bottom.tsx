import { useMatchRoute } from "@tanstack/react-router";
import { useShortcut } from "@workspace/ui/blocks/shortcuts/shortcut-context";
import { ShortcutHint } from "@workspace/ui/blocks/shortcuts/shortcut-hint";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@workspace/ui/components/sidebar";
import { Bolt } from "lucide-react";
import { useTranslation } from "react-i18next";

export function NavBottom() {
  const matchRoute = useMatchRoute();
  const { t } = useTranslation();
  const { openSettings } = useShortcut();

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          isActive={Boolean(matchRoute({ fuzzy: true, to: "/settings" }))}
          onClick={openSettings}
        >
          <Bolt strokeWidth={1.5} />
          <span>{t("settings.title")}</span>
          <ShortcutHint
            className="ml-auto bg-neutral-0 opacity-0 shadow-2xs transition-opacity group-hover/menu-button:opacity-100"
            id="open-settings"
          />
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
