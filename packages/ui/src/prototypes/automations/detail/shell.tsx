import {
  BotIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  FolderOpenIcon,
  PlusIcon,
  SettingsIcon,
} from "@workspace/ui/icons";
import type * as React from "react";
import { useTranslation } from "react-i18next";

import { formatRunTime, useDetailCopy } from "./copy";
import { awaitingReviewCount, BOT_NAMES, PROJECT_NAMES } from "./data";
import type { AutomationDetail } from "./data";

function SidebarRow({
  active = false,
  badge,
  badgeTone = "count",
  children,
  icon,
  shortcut,
}: {
  readonly active?: boolean;
  readonly badge?: string;
  readonly badgeTone?: "count" | "warning";
  readonly children: React.ReactNode;
  readonly icon: React.ReactNode;
  readonly shortcut?: string;
}) {
  return (
    <div
      className={
        active
          ? "flex h-8 items-center gap-2 rounded-md bg-sidebar-accent px-2 font-medium text-sidebar-accent-foreground text-sm"
          : "flex h-8 items-center gap-2 rounded-md px-2 text-sidebar-foreground text-sm"
      }
    >
      <span className="[&_svg]:size-4 [&_svg]:shrink-0">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {badge === undefined ? null : badgeTone === "warning" ? (
        <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 font-medium text-warning-foreground text-xs tabular-nums">
          {badge}
        </span>
      ) : (
        <span className="text-sidebar-foreground/40 text-xs tabular-nums">
          {badge}
        </span>
      )}
      {shortcut === undefined ? null : (
        <span className="text-sidebar-foreground/40 text-xs">{shortcut}</span>
      )}
    </div>
  );
}

function SidebarGroupLabel({
  children,
}: {
  readonly children: React.ReactNode;
}) {
  return (
    <div className="flex h-8 items-center px-2 font-medium text-sidebar-foreground/60 text-xs">
      {children}
    </div>
  );
}

function SidebarAutomation({
  automation,
  expanded,
  now,
}: {
  readonly automation: AutomationDetail;
  readonly expanded: boolean;
  readonly now: number;
}) {
  const { i18n } = useTranslation();
  const waiting = awaitingReviewCount(automation);

  return (
    <div className="flex flex-col">
      <SidebarRow
        badge={String(waiting > 0 ? waiting : automation.runs.length)}
        badgeTone={waiting > 0 ? "warning" : "count"}
        icon={expanded ? <FolderOpenIcon /> : <FolderIcon />}
      >
        <span className="flex items-center gap-1">
          <span className="text-sidebar-foreground/40">
            {expanded ? (
              <ChevronDownIcon className="size-3" />
            ) : (
              <ChevronRightIcon className="size-3" />
            )}
          </span>
          <span className="truncate">{automation.name}</span>
        </span>
      </SidebarRow>
      {expanded
        ? automation.runs.map((run) => (
            <div
              className="flex h-7 items-center gap-2 rounded-md pr-2 pl-9 text-sidebar-foreground/60 text-xs"
              key={run.id}
            >
              <span className="min-w-0 flex-1 truncate">
                {formatRunTime(run.at, now, i18n.language)} · {run.title}
              </span>
              {run.status === "waiting" ? (
                <span className="size-1.5 shrink-0 rounded-full bg-warning" />
              ) : null}
            </div>
          ))
        : null}
    </div>
  );
}

/**
 * The sidebar around the page, drawn from the same runs the page shows.
 * It is context only: the variants live in the main pane.
 */
export function PrototypeSidebar({
  activeAutomationId,
  automations,
  now,
}: {
  readonly activeAutomationId: string | null;
  readonly automations: AutomationDetail[];
  readonly now: number;
}) {
  const { t } = useTranslation();
  const copy = useDetailCopy();
  const waiting = automations.reduce(
    (count, automation) => count + awaitingReviewCount(automation),
    0
  );

  return (
    <aside
      aria-hidden="true"
      className="pointer-events-none hidden w-64 shrink-0 select-none flex-col px-2 py-2 md:flex"
    >
      <div className="flex flex-col gap-0.5">
        <SidebarRow icon={<PlusIcon />} shortcut="⌘N">
          {copy.newSession}
        </SidebarRow>
        <SidebarRow
          active
          badge={waiting > 0 ? String(waiting) : undefined}
          badgeTone="warning"
          icon={<CalendarClockIcon />}
        >
          {t("automations.title")}
        </SidebarRow>
      </div>

      <div className="mt-3 flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
        <div className="flex flex-col gap-0.5">
          <SidebarGroupLabel>{t("automations.title")}</SidebarGroupLabel>
          {automations
            .filter(
              (automation) =>
                automation.runs.length > 0 ||
                automation.id === activeAutomationId
            )
            .map((automation) => (
              <SidebarAutomation
                automation={automation}
                expanded={automation.id === activeAutomationId}
                key={automation.id}
                now={now}
              />
            ))}
        </div>

        <div className="flex flex-col gap-0.5">
          <SidebarGroupLabel>{copy.bots}</SidebarGroupLabel>
          {BOT_NAMES.map((bot) => (
            <SidebarRow icon={<BotIcon />} key={bot}>
              {bot}
            </SidebarRow>
          ))}
        </div>

        <div className="flex flex-col gap-0.5">
          <SidebarGroupLabel>{copy.projects}</SidebarGroupLabel>
          {PROJECT_NAMES.map((project) => (
            <SidebarRow icon={<FolderIcon />} key={project}>
              {project}
            </SidebarRow>
          ))}
        </div>
      </div>

      <div>
        <SidebarRow icon={<SettingsIcon />}>{copy.settingsNav}</SidebarRow>
      </div>
    </aside>
  );
}

/**
 * The card that every route of the product draws in the main pane.
 * Children fill this card; the sidebar stays outside it.
 */
export function PrototypeShell({
  children,
  sidebar,
}: {
  readonly children: React.ReactNode;
  readonly sidebar: React.ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-sidebar text-sidebar-foreground">
      {sidebar}
      <main className="min-w-0 flex-1 bg-sidebar p-2 max-md:p-0">
        <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg bg-background text-foreground shadow-md max-md:rounded-none max-md:shadow-none">
          {children}
        </div>
      </main>
    </div>
  );
}
