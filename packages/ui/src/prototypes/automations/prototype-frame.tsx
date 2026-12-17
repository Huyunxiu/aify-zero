import { cn } from "@workspace/ui/lib/utils";
import {
  BotIcon,
  CalendarClockIcon,
  FolderIcon,
  HistoryIcon,
  PlusIcon,
  SettingsIcon,
} from "lucide-react";
import type * as React from "react";
import { useTranslation } from "react-i18next";

import { usePrototypeCopy } from "./prototype-shared";

function SidebarRow({
  active = false,
  badge,
  children,
  icon,
  onClick,
  shortcut,
}: {
  readonly active?: boolean;
  readonly badge?: string;
  readonly children: React.ReactNode;
  readonly icon: React.ReactNode;
  readonly onClick?: () => void;
  readonly shortcut?: string;
}) {
  const className = cn(
    "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm",
    active
      ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
      : "text-sidebar-foreground",
    onClick === undefined
      ? undefined
      : "cursor-pointer transition-colors hover:bg-sidebar-accent/60"
  );

  const content = (
    <>
      <span className="[&_svg]:size-4 [&_svg]:shrink-0">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {badge === undefined ? null : (
        <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 font-medium text-[10px] text-warning-foreground tabular-nums">
          {badge}
        </span>
      )}
      {shortcut === undefined ? null : (
        <span className="text-[11px] text-sidebar-foreground/40">
          {shortcut}
        </span>
      )}
    </>
  );

  if (onClick === undefined) {
    return <div className={className}>{content}</div>;
  }

  return (
    <button
      aria-current={active ? "page" : undefined}
      className={className}
      onClick={onClick}
      type="button"
    >
      {content}
    </button>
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

export function PrototypeFrame({
  activeNav = "automations",
  children,
  onNavigate,
  runBadge,
  showRuns = false,
}: {
  readonly activeNav?: "automations" | "runs";
  readonly children: React.ReactNode;
  readonly onNavigate?: (target: "automations" | "runs") => void;
  readonly runBadge?: number;
  readonly showRuns?: boolean;
}) {
  const { t } = useTranslation();
  const copy = usePrototypeCopy();
  const interactive = onNavigate !== undefined;

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-sidebar text-sidebar-foreground">
      <aside
        aria-hidden={interactive ? undefined : "true"}
        className={cn(
          "hidden w-64 shrink-0 flex-col px-2 py-2 md:flex",
          interactive ? undefined : "pointer-events-none select-none"
        )}
      >
        <div className="flex flex-col gap-0.5">
          <SidebarRow icon={<PlusIcon />} shortcut="⌘N">
            {t("sessions.create")}
          </SidebarRow>
          <SidebarRow
            active={activeNav === "automations"}
            badge={
              showRuns
                ? undefined
                : runBadge !== undefined && runBadge > 0
                  ? runBadge.toString()
                  : undefined
            }
            icon={<CalendarClockIcon />}
            onClick={
              onNavigate === undefined
                ? undefined
                : () => {
                    onNavigate("automations");
                  }
            }
          >
            {t("automations.open")}
          </SidebarRow>
          {showRuns ? (
            <SidebarRow
              active={activeNav === "runs"}
              badge={
                runBadge !== undefined && runBadge > 0
                  ? runBadge.toString()
                  : undefined
              }
              icon={<HistoryIcon />}
              onClick={
                onNavigate === undefined
                  ? undefined
                  : () => {
                      onNavigate("runs");
                    }
              }
            >
              {copy.runsTitle}
            </SidebarRow>
          ) : null}
        </div>

        <div className="mt-4 flex flex-col gap-0.5">
          <SidebarGroupLabel>{t("bots.title")}</SidebarGroupLabel>
          <SidebarRow icon={<BotIcon />}>Aify</SidebarRow>
          <SidebarRow icon={<BotIcon />}>Review Bot</SidebarRow>
        </div>

        <div className="mt-4 flex flex-col gap-0.5">
          <SidebarGroupLabel>{t("projects.title")}</SidebarGroupLabel>
          <SidebarRow icon={<FolderIcon />}>Web app</SidebarRow>
          <SidebarRow icon={<FolderIcon />}>Design System</SidebarRow>
        </div>

        <div className="mt-auto">
          <SidebarRow icon={<SettingsIcon />}>{t("settings.title")}</SidebarRow>
        </div>
      </aside>

      <main className="min-w-0 flex-1 bg-sidebar p-2 max-md:p-0">
        <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg bg-background text-foreground shadow-md max-md:rounded-none max-md:shadow-none">
          {children}
        </div>
      </main>
    </div>
  );
}
