import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { AutomationFolder } from "@workspace/agent-client";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@workspace/ui/components/collapsible";
import { DropdownMenuItem } from "@workspace/ui/components/dropdown-menu";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSubButton,
} from "@workspace/ui/components/sidebar";
import { AlertTriangleIcon, CalendarClockIcon } from "@workspace/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  AUTOMATION_POLL_MS,
  AUTOMATION_QUERY_KEYS,
} from "../lib/automation-queries";
import { client } from "../lib/orpc";
import { automationName } from "./automations/automation-format";
import { SessionStatus } from "./session-status";
import { SidebarRowMenu } from "./sidebar-row-menu";

/** One Automation folder: the runs it owns, newest first. */
function AutomationSessions({ automationId }: { automationId: string }) {
  const navigate = useNavigate();
  const { t } = useTranslation();

  const { data } = useQuery({
    queryKey: AUTOMATION_QUERY_KEYS.sessions(automationId),
    queryFn: async () => await client.automation.sessions({ automationId }),
  });

  const sessions = data?.sessions ?? [];

  return (
    <ul className="ml-3.5 flex flex-col gap-0.5 border-sidebar-border border-l pl-2">
      {sessions.map((session) => (
        <li key={session.id}>
          <SidebarMenuSubButton
            className="w-full cursor-pointer"
            onClick={() => {
              void navigate({ to: `/sessions/${session.id}` });
            }}
            render={<button type="button" />}
          >
            <SessionStatus
              className="size-3.5 shrink-0"
              status={session.status}
            />
            <span className="truncate">
              {session.title || t("sessions.untitled")}
            </span>
          </SidebarMenuSubButton>
        </li>
      ))}
      {sessions.length === 0 ? (
        <li className="px-2 py-1 text-sidebar-foreground/50 text-xs">
          {t("automations.emptyFolders")}
        </li>
      ) : null}
    </ul>
  );
}

/** One row of the group: a folder that opens the runs of one Automation. */
function AutomationFolderItem({ folder }: { folder: AutomationFolder }) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const name = automationName(folder.automation);

  return (
    <Collapsible
      onOpenChange={setOpen}
      open={open}
      render={<SidebarMenuItem />}
    >
      <div className="group/item relative flex items-center">
        <CollapsibleTrigger
          render={
            <SidebarMenuButton className="group/folder-row cursor-pointer pr-8" />
          }
        >
          <CalendarClockIcon className="size-4" />
          <span className="truncate">{name}</span>
          {folder.waitReview > 0 ? (
            <span
              aria-label={t("automations.waitReviewCount", {
                count: folder.waitReview,
              })}
              className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full bg-warning/15 px-1.5 py-0.5 text-warning text-xs tabular-nums"
              title={t("automations.badgeWaitReview", {
                count: folder.waitReview,
              })}
            >
              <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />
              <span>{folder.waitReview}</span>
            </span>
          ) : (
            <span className="ml-auto shrink-0 text-sidebar-foreground/60 text-xs tabular-nums">
              {folder.sessionCount}
            </span>
          )}
        </CollapsibleTrigger>
        <SidebarRowMenu
          label={t("automations.actions")}
          className="opacity-0 group-focus-within/item:opacity-100 group-hover/item:opacity-100"
        >
          {/* One action: the folder is a list of runs, and its owner is opened
              on its own page. */}
          <DropdownMenuItem
            onClick={() => {
              void navigate({
                params: { automationId: folder.automation.id },
                search: {},
                to: "/automations/$automationId",
              });
            }}
          >
            <CalendarClockIcon />
            {t("automations.openAutomation")}
          </DropdownMenuItem>
        </SidebarRowMenu>
      </div>
      <CollapsibleContent>
        <AutomationSessions automationId={folder.automation.id} />
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The sidebar `Automations` group.
 *
 * It shows only Automations that have at least one run: an Automation with no
 * history has nothing to open, and the group stays out of the way until there is
 * something to read. A run never enters the Bot or Project list, so this group is
 * the only place the reads appear.
 */
export function NavAutomations() {
  const { t } = useTranslation();

  const { data } = useQuery({
    queryKey: AUTOMATION_QUERY_KEYS.folders,
    queryFn: async () => await client.automation.folders(),
    refetchInterval: AUTOMATION_POLL_MS,
  });

  const folders = data?.folders ?? [];

  if (folders.length === 0) {
    return null;
  }

  return (
    <Collapsible
      defaultOpen
      render={
        <SidebarGroup className="group-data-[collapsible=icon]:hidden py-0" />
      }
    >
      <CollapsibleTrigger
        render={
          <SidebarGroupLabel className="min-w-0 flex-1 cursor-pointer pr-8 font-normal" />
        }
      >
        <span className="truncate">{t("automations.title")}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <SidebarGroupContent>
          <SidebarMenu>
            {folders.map((folder) => (
              <AutomationFolderItem
                folder={folder}
                key={folder.automation.id}
              />
            ))}
          </SidebarMenu>
        </SidebarGroupContent>
      </CollapsibleContent>
    </Collapsible>
  );
}
