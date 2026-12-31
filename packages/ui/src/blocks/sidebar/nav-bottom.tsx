import { useShortcut } from "@workspace/ui/blocks/shortcuts/shortcut-context";
import { ShortcutHint } from "@workspace/ui/blocks/shortcuts/shortcut-hint";
import { Button } from "@workspace/ui/components/button";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@workspace/ui/components/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/ui/components/tooltip";
import {
  formatDownloadSpeed,
  useDesktopUpdate,
} from "@workspace/ui/hooks/use-desktop-update";
import type { UseDesktopUpdateResult } from "@workspace/ui/hooks/use-desktop-update";
import {
  BotIcon,
  CalendarClockIcon,
  DownloadIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  SettingsIcon,
} from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { KubaiFolderIcon } from "../folder-icon";

export type SidebarSection = "bots" | "projects" | "automations";

function SidebarSectionButton({
  label,
  onClick,
  pressed,
  tone = "neutral",
  tooltip,
  children,
}: {
  readonly children: ReactNode;
  readonly label: string;
  readonly onClick: () => void;
  readonly pressed?: boolean;
  readonly tone?: "active" | "inactive" | "neutral";
  readonly tooltip?: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            aria-pressed={pressed}
            className={cn(
              "bg-transparent text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
              tone === "inactive" && "text-sidebar-foreground/50"
            )}
            onClick={onClick}
            size="icon-sm"
            type="button"
            variant="ghost"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="top">{tooltip ?? label}</TooltipContent>
    </Tooltip>
  );
}

/** Compact sidebar entry shown only when a desktop update needs attention or is active. */
export function SidebarUpdateItem({
  onOpenSettings,
  updater,
}: {
  readonly onOpenSettings: () => void;
  readonly updater?: UseDesktopUpdateResult | null;
}) {
  const resolvedUpdater = useDesktopUpdate(updater);
  if (resolvedUpdater === null) {
    return null;
  }
  return (
    <SidebarUpdateItemContent
      onOpenSettings={onOpenSettings}
      updater={resolvedUpdater}
    />
  );
}

function SidebarUpdateItemContent({
  onOpenSettings,
  updater,
}: {
  readonly onOpenSettings: () => void;
  readonly updater: UseDesktopUpdateResult;
}) {
  const { t } = useTranslation();
  const { status } = updater.snapshot;
  if (
    status.state !== "available" &&
    status.state !== "downloading" &&
    status.state !== "verifying" &&
    status.state !== "ready"
  ) {
    return null;
  }

  if (status.state === "available") {
    return (
      <SidebarMenuItem>
        <SidebarMenuButton
          onClick={() => {
            void updater.download();
          }}
        >
          <DownloadIcon strokeWidth={1.5} />
          <span className="truncate tabular-nums">
            {t("sidebar.update.available", { version: status.version })}
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  }

  if (status.state === "downloading") {
    return (
      <SidebarMenuItem>
        <SidebarMenuButton onClick={onOpenSettings}>
          <LoaderCircleIcon className="animate-spin" strokeWidth={1.5} />
          <span className="truncate tabular-nums">
            {t("sidebar.update.downloading", {
              percent: Math.round(status.progress.percent),
            })}
          </span>
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">
            {formatDownloadSpeed(status.progress.bytesPerSecond)}
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  }

  if (status.state === "verifying") {
    return (
      <SidebarMenuItem>
        <SidebarMenuButton onClick={onOpenSettings}>
          <LoaderCircleIcon className="animate-spin" strokeWidth={1.5} />
          <span className="truncate">{t("sidebar.update.verifying")}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  }

  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        className="text-primary"
        onClick={() => {
          void updater.install();
        }}
      >
        <RefreshCwIcon strokeWidth={1.5} />
        <span className="truncate">{t("sidebar.update.ready")}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

export function NavBottomContent({
  activeSection,
  onSectionChange,
  onOpenSettings,
  updater,
  shortcutHint,
}: {
  readonly activeSection: SidebarSection;
  readonly onSectionChange: (section: SidebarSection) => void;
  readonly onOpenSettings: () => void;
  readonly updater?: UseDesktopUpdateResult | null;
  readonly shortcutHint?: ReactNode;
}) {
  const { t } = useTranslation();

  return (
    <>
      <SidebarMenu>
        <SidebarUpdateItem onOpenSettings={onOpenSettings} updater={updater} />
      </SidebarMenu>
      <div
        className="flex items-center justify-between gap-2 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:gap-0.5"
        data-slot="sidebar-sections"
      >
        <div className="flex items-center gap-0.5 group-data-[collapsible=icon]:flex-col">
          <SidebarSectionButton
            label={t("bots.title")}
            onClick={() => {
              onSectionChange("bots");
            }}
            pressed={activeSection === "bots"}
            tone={activeSection === "bots" ? "active" : "inactive"}
          >
            <BotIcon aria-hidden strokeWidth={2} />
          </SidebarSectionButton>
          <SidebarSectionButton
            label={t("projects.title")}
            onClick={() => {
              onSectionChange("projects");
            }}
            pressed={activeSection === "projects"}
            tone={activeSection === "projects" ? "active" : "inactive"}
          >
            <KubaiFolderIcon aria-hidden strokeWidth={2} />
          </SidebarSectionButton>
          <SidebarSectionButton
            label={t("automations.open")}
            onClick={() => {
              onSectionChange("automations");
            }}
            pressed={activeSection === "automations"}
            tone={activeSection === "automations" ? "active" : "inactive"}
          >
            <CalendarClockIcon aria-hidden strokeWidth={2} />
          </SidebarSectionButton>
        </div>
        <SidebarSectionButton
          label={t("settings.title")}
          onClick={onOpenSettings}
          tooltip={
            <>
              <span>{t("settings.title")}</span>
              {shortcutHint}
            </>
          }
        >
          <SettingsIcon aria-hidden className="size-3.5" strokeWidth={2} />
        </SidebarSectionButton>
      </div>
    </>
  );
}

export function NavBottom({
  activeSection,
  onSectionChange,
}: {
  readonly activeSection: SidebarSection;
  readonly onSectionChange: (section: SidebarSection) => void;
}) {
  const { openSettings } = useShortcut();

  return (
    <NavBottomContent
      activeSection={activeSection}
      onOpenSettings={openSettings}
      onSectionChange={onSectionChange}
      shortcutHint={
        <ShortcutHint className="text-background/70" id="open-settings" />
      }
    />
  );
}
