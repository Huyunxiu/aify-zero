import { useMatchRoute, useNavigate } from "@tanstack/react-router";
import { SidebarMenuButton } from "@workspace/ui/components/sidebar";
import { PuzzleIcon } from "@workspace/ui/icons";
import { useTranslation } from "react-i18next";

/**
 * The `Capabilities` entry of the sidebar header.
 *
 * Sits below `Automations` and opens the Capabilities Page in the main pane so
 * the sidebar stays visible and the active session remains mounted.
 */
export function CapabilitiesButton() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const matchRoute = useMatchRoute();
  const active = Boolean(matchRoute({ to: "/capabilities", fuzzy: true }));

  return (
    <SidebarMenuButton
      isActive={active}
      onClick={() => {
        void navigate({ to: "/capabilities" });
      }}
    >
      <PuzzleIcon />
      <span>{t("capabilities.open")}</span>
    </SidebarMenuButton>
  );
}
