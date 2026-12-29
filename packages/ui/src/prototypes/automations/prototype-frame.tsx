import {
  BotIcon,
  CalendarClockIcon,
  FolderIcon,
  PlusIcon,
  SettingsIcon,
} from "@workspace/ui/icons";
import type * as React from "react";
import { useTranslation } from "react-i18next";

function SidebarRow({
  active = false,
  badge,
  children,
  icon,
  shortcut,
}: {
  readonly active?: boolean;
  readonly badge?: string;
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
      {badge === undefined ? null : (
        <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 font-medium text-warning-foreground text-xs tabular-nums">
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

export function PrototypeFrame({
  children,
}: {
  readonly children: React.ReactNode;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-sidebar text-sidebar-foreground">
      <aside
        aria-hidden="true"
        className="pointer-events-none hidden w-64 shrink-0 select-none flex-col px-2 py-2 md:flex"
      >
        <div className="flex flex-col gap-0.5">
          <SidebarRow icon={<PlusIcon />} shortcut="⌘N">
            {t("sessions.create")}
          </SidebarRow>
          <SidebarRow active badge="1" icon={<CalendarClockIcon />}>
            {t("automations.open")}
          </SidebarRow>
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
        <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-background text-foreground shadow-md max-md:rounded-none max-md:border-0 max-md:shadow-none">
          {children}
        </div>
      </main>
    </div>
  );
}
