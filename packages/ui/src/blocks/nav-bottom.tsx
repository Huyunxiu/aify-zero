import { useMatchRoute } from "@tanstack/react-router";
import { useShortcut } from "@workspace/ui/blocks/shortcuts/shortcut-context";
import { ShortcutHint } from "@workspace/ui/blocks/shortcuts/shortcut-hint";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@workspace/ui/components/sidebar";
import {
  formatDownloadSpeed,
  useDesktopUpdate,
} from "@workspace/ui/hooks/use-desktop-update";
import type { UseDesktopUpdateResult } from "@workspace/ui/hooks/use-desktop-update";
import {
  Bolt,
  DownloadIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
} from "@workspace/ui/icons";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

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
  onOpenSettings,
  settingsActive,
  updater,
  shortcutHint,
}: {
  readonly onOpenSettings: () => void;
  readonly settingsActive: boolean;
  readonly updater?: UseDesktopUpdateResult | null;
  readonly shortcutHint?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <SidebarMenu>
      <SidebarUpdateItem onOpenSettings={onOpenSettings} updater={updater} />
      <SidebarMenuItem>
        <SidebarMenuButton isActive={settingsActive} onClick={onOpenSettings}>
          <Bolt strokeWidth={1.5} />
          <span>{t("settings.title")}</span>
          {shortcutHint}
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export function NavBottom() {
  const matchRoute = useMatchRoute();
  const { openSettings } = useShortcut();

  return (
    <NavBottomContent
      onOpenSettings={openSettings}
      settingsActive={Boolean(matchRoute({ fuzzy: true, to: "/settings" }))}
      shortcutHint={
        <ShortcutHint
          className="ml-auto opacity-0 transition-opacity group-hover/menu-button:opacity-100"
          id="open-settings"
        />
      }
    />
  );
}
