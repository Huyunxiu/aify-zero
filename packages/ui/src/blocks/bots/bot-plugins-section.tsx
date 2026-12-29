import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@workspace/ui/components/button";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { Switch } from "@workspace/ui/components/switch";
import { ExternalLinkIcon } from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";

import {
  computeNextBotPluginsConfig,
  isBotUsingPlugin,
} from "../capabilities/bot-assignment";
import {
  CapabilityOriginBadge,
  PluginHealthBadge,
} from "../capabilities/plugins/plugin-badges";
import { PluginContextDiagnostics } from "../capabilities/plugins/plugin-context-diagnostics";
import {
  formatPinLabel,
  pluginCapabilityOrigin,
  pluginDisplayName,
} from "../capabilities/plugins/plugin-queries";
import {
  SettingGroup,
  SettingGroupHeader,
  SettingGroupTitle,
  SettingItem,
  SettingItemActions,
  SettingItemContent,
  SettingItemTitle,
  SettingSeparator,
} from "../settings/setting-frame";
import { useBotSettings } from "./bot-settings-context";

/** Bot-scoped Plugin activation (`all` vs `selected`) and effective contextual diagnostics. */
export function BotPluginsSection() {
  const { bot, isSaving, onUpdate } = useBotSettings();
  const { t } = useTranslation();
  const navigate = useNavigate();

  const pluginsQuery = useQuery({
    queryKey: ["plugins"],
    queryFn: async () => await client.plugin.list(),
  });

  const plugins = pluginsQuery.data?.items ?? [];

  const setMode = (mode: "all" | "selected") => {
    void onUpdate({
      plugins: {
        ...bot.plugins,
        mode,
      },
    });
  };

  return (
    <div className="mx-auto flex w-2xl flex-col gap-6">
      <div>
        <SettingGroupHeader>
          <SettingGroupTitle>
            {t("capabilities.plugins.context.botPluginsTitle")}
          </SettingGroupTitle>
        </SettingGroupHeader>

        <SettingGroup>
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>{t("bots.sections.plugins")}</SettingItemTitle>
            </SettingItemContent>
            <SettingItemActions>
              <SegmentedControl
                onValueChange={(next) => {
                  if (next === "all" || next === "selected") {
                    setMode(next);
                  }
                }}
                size="sm"
                value={bot.plugins.mode}
              >
                <SegmentedControlItem value="all">
                  {t("capabilities.plugins.context.botModeAll")}
                </SegmentedControlItem>
                <SegmentedControlItem value="selected">
                  {t("capabilities.plugins.context.botModeSelected")}
                </SegmentedControlItem>
              </SegmentedControl>
            </SettingItemActions>
          </SettingItem>

          {plugins.length === 0 ? (
            <>
              <SettingSeparator />
              <div className="flex h-16 items-center justify-center text-muted-foreground text-sm">
                {t("capabilities.plugins.empty")}
              </div>
            </>
          ) : (
            plugins.map((plugin) => {
              const name = pluginDisplayName(plugin);
              const enabledForBot = isBotUsingPlugin(
                bot.plugins,
                plugin.record.installId,
                plugin.record.defaultForAllBots,
                plugin.record.installedBy
              );

              return (
                <Fragment key={plugin.record.installId}>
                  <SettingSeparator />
                  <SettingItem variant="muted">
                    <SettingItemContent>
                      <SettingItemTitle className="flex flex-wrap items-center gap-2">
                        <span
                          className={
                            plugin.record.enabled && enabledForBot
                              ? "font-medium"
                              : "font-medium text-muted-foreground"
                          }
                        >
                          {name}
                        </span>
                        <CapabilityOriginBadge
                          isLocalDev={
                            plugin.record.installMode === "local-link"
                          }
                          origin={pluginCapabilityOrigin(plugin)}
                        />
                        <span className="font-mono text-muted-foreground text-xs">
                          {formatPinLabel(
                            plugin.record.pin,
                            t("capabilities.plugins.pinLocal")
                          )}
                        </span>
                        {plugin.record.status !== "active" ? (
                          <PluginHealthBadge health={plugin.record.status} />
                        ) : null}
                      </SettingItemTitle>
                    </SettingItemContent>

                    <SettingItemActions className="flex items-center gap-1.5">
                      <Button
                        onClick={() => {
                          void navigate({
                            params: { installId: plugin.record.installId },
                            search: {
                              botId: bot.id,
                              scope: "bot",
                              tab: "config",
                            },
                            to: "/capabilities/plugins/$installId",
                          });
                        }}
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        <ExternalLinkIcon aria-hidden className="size-3.5" />
                        {t("capabilities.plugins.actions.configure")}
                      </Button>

                      <Switch
                        aria-label={t("capabilities.plugins.enableLabel", {
                          name,
                        })}
                        checked={enabledForBot}
                        disabled={isSaving || !plugin.record.enabled}
                        onCheckedChange={(checked) => {
                          const { plugins: nextPlugins } =
                            computeNextBotPluginsConfig(
                              bot.plugins,
                              plugin.record.installId,
                              checked,
                              plugin.record.defaultForAllBots
                            );
                          void onUpdate({ plugins: nextPlugins });
                        }}
                      />
                    </SettingItemActions>
                  </SettingItem>
                </Fragment>
              );
            })
          )}
        </SettingGroup>
      </div>

      <PluginContextDiagnostics botId={bot.id} />
    </div>
  );
}
