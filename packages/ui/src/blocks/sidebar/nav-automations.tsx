import { useQuery } from "@tanstack/react-query";
import { useMatchRoute, useNavigate } from "@tanstack/react-router";
import type { AutomationFolder } from "@workspace/agent-client";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@workspace/ui/components/collapsible";
import { DropdownMenuItem } from "@workspace/ui/components/dropdown-menu";
import { HoverScrollText } from "@workspace/ui/components/hover-scroll-text";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSubButton,
} from "@workspace/ui/components/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/ui/components/tooltip";
import {
  AlertTriangleIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  PlusIcon,
} from "@workspace/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { client } from "../../lib/transport/orpc";
import { automationName } from "../automations/automation-format";
import {
  AUTOMATION_POLL_MS,
  AUTOMATION_QUERY_KEYS,
} from "../automations/automation-queries";
import { RelativeTime } from "../relative-time";
import { SessionList } from "../session/session-list";
import { SessionStatus } from "../session/session-status";
import { SidebarRowMenu } from "./sidebar-row-menu";

/** One Automation folder: the runs it owns, newest first. */
function AutomationSessions({ automationId }: { automationId: string }) {
  const navigate = useNavigate();
  const matchRoute = useMatchRoute();
  const { t } = useTranslation();

  const { data } = useQuery({
    queryKey: AUTOMATION_QUERY_KEYS.sessions(automationId),
    queryFn: async () => await client.automation.sessions({ automationId }),
  });

  const sessions = data?.sessions ?? [];

  return (
    <SessionList>
      {sessions.map((session) => {
        const isCurrent = Boolean(
          matchRoute({
            to: "/sessions/$sessionId",
            params: { sessionId: session.id },
          })
        );

        return (
          <SidebarMenuItem key={session.id} className="group/item">
            <SidebarMenuSubButton
              className="group/scroll w-full cursor-pointer transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
              isActive={isCurrent}
              onClick={() => {
                void navigate({
                  to: "/sessions/$sessionId",
                  params: { sessionId: session.id },
                });
              }}
              render={<button type="button" />}
            >
              <SessionStatus status={session.status} />
              <HoverScrollText
                className="flex-1"
                value={session.title || t("sessions.untitled")}
              />
              <RelativeTime at={new Date(session.lastActivity)} />
            </SidebarMenuSubButton>
          </SidebarMenuItem>
        );
      })}
      {sessions.length === 0 ? (
        <li className="px-2 py-1 text-sidebar-foreground/50 text-xs">
          {t("automations.emptyFolders")}
        </li>
      ) : null}
    </SessionList>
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
            <SidebarMenuButton className="group/folder-row cursor-pointer transition-colors duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none" />
          }
        >
          <CalendarClockIcon className="size-4.5!" />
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
        <SidebarRowMenu label={t("automations.actions")}>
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
  const navigate = useNavigate();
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
      <div className="group/label relative flex items-center">
        <CollapsibleTrigger
          render={
            <SidebarGroupLabel className="min-w-0 flex-1 cursor-pointer items-center pr-8 [&>svg]:-rotate-90 [&>svg]:opacity-0 [&>svg]:transition-all data-open:[&>svg]:rotate-0 group-hover/label:[&>svg]:opacity-100 focus-visible:[&>svg]:opacity-100 font-normal" />
          }
        >
          <span className="truncate">{t("automations.title")}</span>
          <ChevronDownIcon className="ml-1" />
        </CollapsibleTrigger>
        <Tooltip>
          <TooltipTrigger
            render={
              <SidebarMenuAction
                aria-label={t("automations.newAutomation")}
                onClick={() => {
                  void navigate({ to: "/automations/new" });
                }}
              />
            }
          >
            <PlusIcon />
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {t("automations.newAutomation")}
          </TooltipContent>
        </Tooltip>
      </div>
      <CollapsibleContent>
        <SidebarGroupContent className="scroll-fade scrollbar-none max-h-[40vh] overflow-y-auto">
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
