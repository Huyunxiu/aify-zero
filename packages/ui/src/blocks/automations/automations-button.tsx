import { useQuery } from "@tanstack/react-query";
import { useMatchRoute, useNavigate } from "@tanstack/react-router";
import { SidebarMenuButton } from "@workspace/ui/components/sidebar";
import { CalendarClockIcon } from "@workspace/ui/icons";
import { useTranslation } from "react-i18next";

import { client } from "../../lib/transport/orpc";
import {
  AUTOMATION_POLL_MS,
  AUTOMATION_QUERY_KEYS,
} from "./automation-queries";

/**
 * The `Automations` entry of the sidebar header.
 *
 * It sits below `New Session` and opens the page in the main pane, so the
 * sidebar never leaves the screen. Its badge counts the runs that wait for a
 * decision first: an approval is the one thing an unattended run cannot finish
 * alone. Only when none waits does it fall back to the unread count.
 */
export function AutomationsButton() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const matchRoute = useMatchRoute();

  const { data } = useQuery({
    queryKey: AUTOMATION_QUERY_KEYS.badge,
    queryFn: async () => await client.automation.badge(),
    refetchInterval: AUTOMATION_POLL_MS,
  });

  const waitReview = data?.waitReview ?? 0;
  const unread = data?.unread ?? 0;
  const active = Boolean(matchRoute({ fuzzy: true, to: "/automations" }));

  return (
    <SidebarMenuButton
      isActive={active}
      onClick={() => {
        void navigate({ to: "/automations" });
      }}
    >
      <CalendarClockIcon />
      <span>{t("automations.open")}</span>
      {waitReview > 0 ? (
        <span
          className="ml-auto flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 font-medium text-xs text-warning-foreground tabular-nums"
          title={t("automations.badgeWaitReview", { count: waitReview })}
        >
          {waitReview}
        </span>
      ) : unread > 0 ? (
        <span
          className="ml-auto flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 font-medium text-xs text-primary-foreground tabular-nums"
          title={t("automations.badgeUnread", { count: unread })}
        >
          {unread}
        </span>
      ) : null}
    </SidebarMenuButton>
  );
}
