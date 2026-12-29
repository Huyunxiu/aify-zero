import { useQuery } from "@tanstack/react-query";
import { BOT_DELEGATION_MODES } from "@workspace/agent-client";
import type { BotDelegationMode } from "@workspace/agent-client";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { client } from "@workspace/ui/lib/transport/orpc";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";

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

/**
 * Which other Bots this Bot's sessions may start as Delegated Bots.
 *
 * The Bot itself is never in the list: self-delegation would offer the model the
 * same Bot twice, once as a built-in Subagent type and once by id.
 */
export function BotDelegationSection() {
  const { bot, isSaving, onUpdate } = useBotSettings();
  const { t } = useTranslation();

  // The server answers which Bots may be chosen: active Bots, never this one.
  // The section does not filter the roster itself.
  const candidatesQuery = useQuery({
    queryKey: ["bot-delegation-candidates", bot.id],
    queryFn: async () =>
      await client.bot.delegationCandidates({ botId: bot.id }),
  });

  const others = candidatesQuery.data?.bots ?? [];
  const selected = new Set(bot.delegation.botIds);

  const setMode = (mode: BotDelegationMode) => {
    void onUpdate({ delegation: { ...bot.delegation, mode } });
  };

  const toggleBot = (botId: string, checked: boolean) => {
    const next = new Set(bot.delegation.botIds);
    if (checked) {
      next.add(botId);
    } else {
      next.delete(botId);
    }
    void onUpdate({
      delegation: {
        mode: "selected",
        botIds: [...next],
      },
    });
  };

  return (
    <div className="mx-auto flex w-2xl flex-col gap-6">
      <div>
        <SettingGroupHeader>
          <SettingGroupTitle>{t("bots.sections.delegation")}</SettingGroupTitle>
        </SettingGroupHeader>

        <SettingGroup>
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>{t("bots.delegation.title")}</SettingItemTitle>
            </SettingItemContent>
            <SettingItemActions>
              <SegmentedControl
                onValueChange={(next) => {
                  if (next !== null) {
                    setMode(next);
                  }
                }}
                size="sm"
                value={bot.delegation.mode}
              >
                {BOT_DELEGATION_MODES.map((mode) => (
                  <SegmentedControlItem
                    disabled={isSaving}
                    key={mode}
                    value={mode}
                  >
                    {t(`bots.delegation.modes.${mode}`)}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </SettingItemActions>
          </SettingItem>

          {bot.delegation.mode === "selected" ? (
            <>
              <SettingSeparator />
              {others.length === 0 ? (
                <div className="flex h-16 items-center justify-center text-muted-foreground text-sm">
                  {t("bots.delegation.noBots")}
                </div>
              ) : (
                others.map((candidate, index) => (
                  <Fragment key={candidate.id}>
                    {index > 0 ? <SettingSeparator /> : null}
                    <SettingItem variant="muted">
                      <SettingItemContent className="min-w-0">
                        <SettingItemTitle>{candidate.name}</SettingItemTitle>
                      </SettingItemContent>
                      <SettingItemActions>
                        <Checkbox
                          aria-label={candidate.name}
                          checked={selected.has(candidate.id)}
                          disabled={isSaving}
                          onCheckedChange={(checked) => {
                            toggleBot(candidate.id, checked === true);
                          }}
                        />
                      </SettingItemActions>
                    </SettingItem>
                  </Fragment>
                ))
              )}
            </>
          ) : null}
        </SettingGroup>
      </div>
    </div>
  );
}
