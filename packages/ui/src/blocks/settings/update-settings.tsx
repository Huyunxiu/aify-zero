import type {
  UpdateChannel,
  UpdateMode,
} from "@workspace/shared/desktop-update";
import { Button } from "@workspace/ui/components/button";
import { Progress } from "@workspace/ui/components/progress";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import {
  formatDownloadSpeed,
  useDesktopUpdate,
} from "@workspace/ui/hooks/use-desktop-update";
import type { UseDesktopUpdateResult } from "@workspace/ui/hooks/use-desktop-update";
import {
  DownloadIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  XIcon,
} from "@workspace/ui/icons";
import { useTranslation } from "react-i18next";

import {
  SettingGroup,
  SettingItem,
  SettingItemActions,
  SettingItemContent,
  SettingItemDescription,
  SettingItemFooter,
  SettingItemTitle,
  SettingSeparator,
} from "./setting-frame";

/** Desktop-only update card rendered below General Settings. */
export function UpdateSettings({
  updater,
}: {
  readonly updater?: UseDesktopUpdateResult | null;
} = {}) {
  const resolvedUpdater = useDesktopUpdate(updater);
  if (resolvedUpdater === null) {
    return null;
  }
  return <UpdateSettingsContent updater={resolvedUpdater} />;
}

function UpdateSettingsContent({
  updater,
}: {
  readonly updater: UseDesktopUpdateResult;
}) {
  const { t } = useTranslation();

  const { snapshot } = updater;
  const { status, preferences } = snapshot;

  const modeItems = [
    {
      label: t("settings.general.updates.mode.automatic"),
      value: "automatic",
    },
    {
      label: t("settings.general.updates.mode.manual"),
      value: "manual",
    },
  ];

  const channelItems = [
    {
      label: t("settings.general.updates.channel.stable"),
      value: "stable",
    },
    {
      label: t("settings.general.updates.channel.beta"),
      value: "beta",
    },
  ];

  let statusLabel: string | null = null;
  let isError = false;
  switch (status.state) {
    case "checking":
    case "verifying": {
      statusLabel = null;
      break;
    }
    case "up-to-date": {
      statusLabel = t("settings.general.updates.upToDate");
      break;
    }
    case "available": {
      statusLabel = t("settings.general.updates.available", {
        version: status.version,
      });
      break;
    }
    case "downloading": {
      statusLabel = t("settings.general.updates.downloading", {
        version: status.version,
      });
      break;
    }
    case "ready": {
      statusLabel = t("settings.general.updates.ready");
      break;
    }
    case "error": {
      statusLabel = status.message;
      isError = true;
      break;
    }
    case "idle": {
      statusLabel = null;
      break;
    }
    default: {
      statusLabel = null;
      break;
    }
  }

  return (
    <section className="mt-6 flex flex-col">
      <h2 className="mx-2 mb-3 font-semibold text-base text-foreground">
        {t("settings.general.updates.title")}
      </h2>
      <SettingGroup>
        <SettingItem variant="muted">
          <SettingItemContent className="min-w-0">
            <SettingItemTitle className="block max-w-full truncate tabular-nums">
              {t("settings.general.updates.version", {
                version: snapshot.currentVersion,
              })}
            </SettingItemTitle>
            {statusLabel === null ? null : (
              <SettingItemDescription
                className={
                  isError
                    ? "line-clamp-none wrap-break-word text-destructive"
                    : undefined
                }
              >
                {statusLabel}
              </SettingItemDescription>
            )}
          </SettingItemContent>
          <SettingItemActions>
            {status.state === "checking" || status.state === "verifying" ? (
              <Button disabled size="sm" variant="secondary">
                <LoaderCircleIcon className="animate-spin" />
                {status.state === "checking"
                  ? t("settings.general.updates.checking")
                  : t("settings.general.updates.verifying")}
              </Button>
            ) : status.state === "available" ? (
              <Button
                onClick={() => {
                  void updater.download();
                }}
                size="sm"
                variant="default"
              >
                <DownloadIcon />
                {t("settings.general.updates.download")}
              </Button>
            ) : status.state === "downloading" ? (
              <Button
                onClick={() => {
                  void updater.cancelDownload();
                }}
                size="sm"
                variant="outline"
              >
                <XIcon />
                {t("settings.general.updates.cancel")}
              </Button>
            ) : status.state === "ready" ? (
              <Button
                onClick={() => {
                  void updater.install();
                }}
                size="sm"
                variant="default"
              >
                <RefreshCwIcon />
                {t("settings.general.updates.restartNow")}
              </Button>
            ) : status.state === "error" ? (
              <Button
                onClick={() => {
                  void (status.version === undefined
                    ? updater.check()
                    : updater.download());
                }}
                size="sm"
                variant="secondary"
              >
                {t("settings.general.updates.retry")}
              </Button>
            ) : (
              <Button
                onClick={() => {
                  void updater.check();
                }}
                size="sm"
                variant="secondary"
              >
                {t("settings.general.updates.check")}
              </Button>
            )}
          </SettingItemActions>
          {status.state === "downloading" ? (
            <SettingItemFooter className="mt-1 gap-3">
              <Progress
                aria-label={statusLabel ?? t("settings.general.updates.title")}
                className="h-1.5 flex-1"
                value={status.progress.percent}
              />
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {`${Math.round(status.progress.percent)}% · ${formatDownloadSpeed(status.progress.bytesPerSecond)}`}
              </span>
            </SettingItemFooter>
          ) : null}
        </SettingItem>
        <SettingSeparator />
        <SettingItem variant="muted">
          <SettingItemContent>
            <SettingItemTitle>
              {t("settings.general.updates.mode.title")}
            </SettingItemTitle>
          </SettingItemContent>
          <SettingItemActions>
            <Select
              items={modeItems}
              onValueChange={(nextValue) => {
                if (nextValue === "automatic" || nextValue === "manual") {
                  void updater.setPreferences({
                    mode: nextValue satisfies UpdateMode,
                  });
                }
              }}
              value={preferences.mode}
            >
              <SelectTrigger className="w-36 border-none shadow-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger>
                <SelectGroup>
                  {modeItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </SettingItemActions>
        </SettingItem>
        <SettingSeparator />
        <SettingItem variant="muted">
          <SettingItemContent>
            <SettingItemTitle>
              {t("settings.general.updates.channel.title")}
            </SettingItemTitle>
          </SettingItemContent>
          <SettingItemActions>
            <Select
              items={channelItems}
              onValueChange={(nextValue) => {
                if (nextValue === "stable" || nextValue === "beta") {
                  void updater.setPreferences({
                    channel: nextValue satisfies UpdateChannel,
                  });
                }
              }}
              value={preferences.channel}
            >
              <SelectTrigger className="w-36 border-none shadow-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger>
                <SelectGroup>
                  {channelItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </SettingItemActions>
        </SettingItem>
      </SettingGroup>
    </section>
  );
}
