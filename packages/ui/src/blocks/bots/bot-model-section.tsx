import { useQuery } from "@tanstack/react-query";
import {
  DEFAULT_BOT_COMPACTION_OVERRIDE,
  DEFAULT_RUN_GUARD_SETTINGS,
} from "@workspace/agent-client";
import { ModelEffort } from "@workspace/shared/constants";
import { Button } from "@workspace/ui/components/button";
import { Input } from "@workspace/ui/components/input";
import { Switch } from "@workspace/ui/components/switch";
import { Textarea } from "@workspace/ui/components/textarea";
import { AlertTriangleIcon, XIcon } from "@workspace/ui/icons";
import { flattenModels, sameModel } from "@workspace/ui/lib/models";
import {
  formatBudgetK,
  parseBudgetK,
} from "@workspace/ui/lib/run-guard-budget";
import { client } from "@workspace/ui/lib/transport/orpc";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { ModelSelect } from "../model-select";
import { RunGuardBudgetInput } from "../run-guard-budget-input";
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

export function BotModelSection() {
  const { bot, isSaving, onUpdate } = useBotSettings();
  const { t } = useTranslation();
  const [instructions, setInstructions] = useState(bot.instructions ?? "");
  const [compactionDraft, setCompactionDraft] = useState({
    ...DEFAULT_BOT_COMPACTION_OVERRIDE,
    ...bot.compaction,
  });
  const [runGuardMainK, setRunGuardMainK] = useState(() =>
    formatBudgetK(bot.runGuard?.mainBudgetTokens)
  );
  const [runGuardAutomationK, setRunGuardAutomationK] = useState(() =>
    formatBudgetK(bot.runGuard?.automationBudgetTokens)
  );
  const [runGuardSubagentK, setRunGuardSubagentK] = useState(() =>
    formatBudgetK(bot.runGuard?.subagentBudgetTokens)
  );

  useEffect(() => {
    setInstructions(bot.instructions ?? "");
  }, [bot.id, bot.instructions]);

  useEffect(() => {
    setCompactionDraft({
      ...DEFAULT_BOT_COMPACTION_OVERRIDE,
      ...bot.compaction,
    });
  }, [bot.id, bot.compaction]);

  useEffect(() => {
    setRunGuardMainK(formatBudgetK(bot.runGuard?.mainBudgetTokens));
    setRunGuardAutomationK(formatBudgetK(bot.runGuard?.automationBudgetTokens));
    setRunGuardSubagentK(formatBudgetK(bot.runGuard?.subagentBudgetTokens));
  }, [bot.id, bot.runGuard]);

  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: async () => await client.setting.get(),
  });

  const models = useMemo(
    () => flattenModels(settingsQuery.data?.providers ?? []),
    [settingsQuery.data?.providers]
  );

  const missingSavedModel =
    bot.defaultModel !== null &&
    settingsQuery.isSuccess &&
    !models.some((option) =>
      sameModel(option.ref, bot.defaultModel ?? undefined)
    );

  const trimmedInstructions = instructions.trim();
  const instructionsDirty =
    trimmedInstructions !== (bot.instructions?.trim() ?? "");

  const compactionCustom = bot.compaction !== null;
  const runGuardCustom = bot.runGuard !== null;
  const parsedRunGuardMain = parseBudgetK(runGuardMainK);
  const parsedRunGuardAutomation = parseBudgetK(runGuardAutomationK);
  const parsedRunGuardSubagent = parseBudgetK(runGuardSubagentK);
  const nextRunGuard =
    !parsedRunGuardMain.ok ||
    !parsedRunGuardAutomation.ok ||
    !parsedRunGuardSubagent.ok
      ? null
      : {
          mainBudgetTokens: parsedRunGuardMain.value,
          automationBudgetTokens: parsedRunGuardAutomation.value,
          subagentBudgetTokens: parsedRunGuardSubagent.value,
        };
  const runGuardDirty =
    runGuardCustom &&
    nextRunGuard !== null &&
    (nextRunGuard.mainBudgetTokens !==
      (bot.runGuard?.mainBudgetTokens ?? null) ||
      nextRunGuard.automationBudgetTokens !==
        (bot.runGuard?.automationBudgetTokens ?? null) ||
      nextRunGuard.subagentBudgetTokens !==
        (bot.runGuard?.subagentBudgetTokens ?? null));
  const compactionDirty =
    compactionCustom &&
    (compactionDraft.auto !==
      (bot.compaction?.auto ?? DEFAULT_BOT_COMPACTION_OVERRIDE.auto) ||
      compactionDraft.pruneToolResults !==
        (bot.compaction?.pruneToolResults ??
          DEFAULT_BOT_COMPACTION_OVERRIDE.pruneToolResults) ||
      compactionDraft.thresholdRatio !==
        (bot.compaction?.thresholdRatio ??
          DEFAULT_BOT_COMPACTION_OVERRIDE.thresholdRatio) ||
      compactionDraft.reserveTokens !==
        (bot.compaction?.reserveTokens ??
          DEFAULT_BOT_COMPACTION_OVERRIDE.reserveTokens) ||
      compactionDraft.keepRecentTokens !==
        (bot.compaction?.keepRecentTokens ??
          DEFAULT_BOT_COMPACTION_OVERRIDE.keepRecentTokens) ||
      compactionDraft.maxSummaryTokens !==
        (bot.compaction?.maxSummaryTokens ??
          DEFAULT_BOT_COMPACTION_OVERRIDE.maxSummaryTokens));

  return (
    <div className="mx-auto flex w-2xl flex-col gap-6">
      <div>
        <SettingGroupHeader>
          <SettingGroupTitle>{t("bots.sections.model")}</SettingGroupTitle>
        </SettingGroupHeader>

        {missingSavedModel && bot.defaultModel ? (
          <div
            className="mb-3 flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-900 text-xs dark:text-amber-200"
            role="alert"
          >
            <AlertTriangleIcon className="size-4 shrink-0" />
            <span>
              {t("bots.model.missingWarning", {
                model: `${bot.defaultModel.providerId}/${bot.defaultModel.modelId}`,
              })}
            </span>
          </div>
        ) : null}

        <SettingGroup>
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>
                {t("bots.fields.defaultModel")}
              </SettingItemTitle>
            </SettingItemContent>
            <SettingItemActions>
              <ModelSelect
                models={models}
                model={bot.defaultModel ?? undefined}
                modelEffort={bot.defaultEffort ?? ModelEffort.Default}
                onModelChange={(ref) => {
                  void onUpdate({
                    defaultModel: ref,
                    defaultEffort: bot.defaultEffort ?? ModelEffort.Default,
                  });
                }}
                onModelEffortChange={(effort) => {
                  void onUpdate({ defaultEffort: effort });
                }}
              />
              {bot.defaultModel ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("bots.model.inheritGlobal")}
                  disabled={isSaving}
                  onClick={() => {
                    void onUpdate({
                      defaultModel: null,
                      defaultEffort: null,
                    });
                  }}
                >
                  <XIcon />
                </Button>
              ) : null}
            </SettingItemActions>
          </SettingItem>
        </SettingGroup>
      </div>

      <div>
        <SettingGroupHeader className="flex-row items-center justify-between">
          <SettingGroupTitle className="text-base">
            {t("bots.model.instructionsTitle")}
          </SettingGroupTitle>
          {instructionsDirty ? (
            <Button
              size="sm"
              loading={isSaving}
              disabled={isSaving}
              onClick={() => {
                void onUpdate({
                  instructions:
                    trimmedInstructions === "" ? null : instructions,
                });
              }}
            >
              {t("bots.actions.save")}
            </Button>
          ) : null}
        </SettingGroupHeader>

        <SettingGroup>
          <div className="p-3">
            <Textarea
              rows={7}
              value={instructions}
              aria-label={t("bots.model.instructionsTitle")}
              placeholder={t("bots.model.instructionsPlaceholder")}
              className="min-h-36 resize-y shadow-2xs"
              onChange={(event) => {
                setInstructions(event.target.value);
              }}
            />
          </div>
          <SettingSeparator />
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>
                {t("bots.model.includeGlobalContext")}
              </SettingItemTitle>
            </SettingItemContent>
            <SettingItemActions>
              <Switch
                aria-label={t("bots.model.includeGlobalContext")}
                checked={bot.includeGlobalContext}
                disabled={isSaving}
                onCheckedChange={(checked) => {
                  void onUpdate({ includeGlobalContext: checked });
                }}
              />
            </SettingItemActions>
          </SettingItem>
        </SettingGroup>
      </div>

      <div>
        <SettingGroupHeader className="flex-row items-center justify-between">
          <SettingGroupTitle className="text-base">
            {t("bots.model.compaction.title")}
          </SettingGroupTitle>
          {compactionDirty ? (
            <Button
              size="sm"
              loading={isSaving}
              disabled={isSaving}
              onClick={() => {
                void onUpdate({ compaction: compactionDraft });
              }}
            >
              {t("bots.actions.save")}
            </Button>
          ) : null}
        </SettingGroupHeader>

        <SettingGroup>
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>
                {t("bots.model.compaction.override")}
              </SettingItemTitle>
            </SettingItemContent>
            <SettingItemActions>
              <Switch
                aria-label={t("bots.model.compaction.override")}
                checked={compactionCustom}
                disabled={isSaving}
                onCheckedChange={(checked) => {
                  if (checked) {
                    const next = {
                      ...DEFAULT_BOT_COMPACTION_OVERRIDE,
                      ...settingsQuery.data?.compaction,
                    };
                    setCompactionDraft(next);
                    void onUpdate({ compaction: next });
                  } else {
                    void onUpdate({ compaction: null });
                  }
                }}
              />
            </SettingItemActions>
          </SettingItem>

          {compactionCustom ? (
            <>
              <SettingSeparator />
              <SettingItem variant="muted">
                <SettingItemContent>
                  <SettingItemTitle>
                    {t("bots.model.compaction.auto")}
                  </SettingItemTitle>
                </SettingItemContent>
                <SettingItemActions>
                  <Switch
                    checked={compactionDraft.auto}
                    onCheckedChange={(checked) => {
                      setCompactionDraft((prev) => ({
                        ...prev,
                        auto: checked,
                      }));
                    }}
                  />
                </SettingItemActions>
              </SettingItem>
              <SettingSeparator />
              <SettingItem variant="muted">
                <SettingItemContent>
                  <SettingItemTitle>
                    {t("bots.model.compaction.pruneToolResults")}
                  </SettingItemTitle>
                </SettingItemContent>
                <SettingItemActions>
                  <Switch
                    checked={compactionDraft.pruneToolResults}
                    onCheckedChange={(checked) => {
                      setCompactionDraft((prev) => ({
                        ...prev,
                        pruneToolResults: checked,
                      }));
                    }}
                  />
                </SettingItemActions>
              </SettingItem>
              <SettingSeparator />
              <SettingItem variant="muted">
                <SettingItemContent>
                  <SettingItemTitle>
                    {t("bots.model.compaction.thresholdRatio")}
                  </SettingItemTitle>
                </SettingItemContent>
                <SettingItemActions>
                  <Input
                    type="number"
                    min={0.5}
                    max={0.95}
                    step={0.05}
                    className="w-28 shadow-2xs"
                    value={compactionDraft.thresholdRatio}
                    onChange={(event) => {
                      const val = Number(event.target.value);
                      if (!Number.isNaN(val)) {
                        setCompactionDraft((prev) => ({
                          ...prev,
                          thresholdRatio: Math.min(0.95, Math.max(0.5, val)),
                        }));
                      }
                    }}
                  />
                </SettingItemActions>
              </SettingItem>
              <SettingSeparator />
              <SettingItem variant="muted">
                <SettingItemContent>
                  <SettingItemTitle>
                    {t("bots.model.compaction.keepRecentTokens")}
                  </SettingItemTitle>
                </SettingItemContent>
                <SettingItemActions>
                  <Input
                    type="number"
                    min={0}
                    step={1000}
                    className="w-32 shadow-2xs"
                    value={compactionDraft.keepRecentTokens}
                    onChange={(event) => {
                      const val = Number(event.target.value);
                      if (!Number.isNaN(val) && val >= 0) {
                        setCompactionDraft((prev) => ({
                          ...prev,
                          keepRecentTokens: Math.floor(val),
                        }));
                      }
                    }}
                  />
                </SettingItemActions>
              </SettingItem>
            </>
          ) : null}
        </SettingGroup>
      </div>

      <div>
        <SettingGroupHeader className="flex-row items-center justify-between">
          <SettingGroupTitle className="text-base">
            {t("bots.model.runGuard.title")}
          </SettingGroupTitle>
          {runGuardDirty && nextRunGuard !== null ? (
            <Button
              size="sm"
              loading={isSaving}
              disabled={isSaving}
              onClick={() => {
                void onUpdate({ runGuard: nextRunGuard });
              }}
            >
              {t("bots.actions.save")}
            </Button>
          ) : null}
        </SettingGroupHeader>

        <SettingGroup>
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>
                {t("bots.model.runGuard.override")}
              </SettingItemTitle>
            </SettingItemContent>
            <SettingItemActions>
              <Switch
                aria-label={t("bots.model.runGuard.override")}
                checked={runGuardCustom}
                disabled={isSaving}
                onCheckedChange={(checked) => {
                  if (checked) {
                    const globalGuard =
                      settingsQuery.data?.runGuard ??
                      DEFAULT_RUN_GUARD_SETTINGS;
                    const next = {
                      mainBudgetTokens: globalGuard.mainBudgetTokens,
                      automationBudgetTokens:
                        globalGuard.automationBudgetTokens,
                      subagentBudgetTokens: globalGuard.subagentBudgetTokens,
                    };
                    setRunGuardMainK(formatBudgetK(next.mainBudgetTokens));
                    setRunGuardAutomationK(
                      formatBudgetK(next.automationBudgetTokens)
                    );
                    setRunGuardSubagentK(
                      formatBudgetK(next.subagentBudgetTokens)
                    );
                    void onUpdate({ runGuard: next });
                  } else {
                    void onUpdate({ runGuard: null });
                  }
                }}
              />
            </SettingItemActions>
          </SettingItem>

          {runGuardCustom ? (
            <>
              <SettingSeparator />
              <SettingItem variant="muted">
                <SettingItemContent>
                  <SettingItemTitle>
                    {t("bots.model.runGuard.mainBudget")}
                  </SettingItemTitle>
                </SettingItemContent>
                <SettingItemActions>
                  <RunGuardBudgetInput
                    ariaLabel={t("bots.model.runGuard.mainBudget")}
                    invalid={!parsedRunGuardMain.ok}
                    onChange={setRunGuardMainK}
                    placeholder={t("bots.model.runGuard.unlimited")}
                    value={runGuardMainK}
                  />
                </SettingItemActions>
              </SettingItem>
              <SettingSeparator />
              <SettingItem variant="muted">
                <SettingItemContent>
                  <SettingItemTitle>
                    {t("bots.model.runGuard.automationBudget")}
                  </SettingItemTitle>
                </SettingItemContent>
                <SettingItemActions>
                  <RunGuardBudgetInput
                    ariaLabel={t("bots.model.runGuard.automationBudget")}
                    invalid={!parsedRunGuardAutomation.ok}
                    onChange={setRunGuardAutomationK}
                    placeholder={t("bots.model.runGuard.unlimited")}
                    value={runGuardAutomationK}
                  />
                </SettingItemActions>
              </SettingItem>
              <SettingSeparator />
              <SettingItem variant="muted">
                <SettingItemContent>
                  <SettingItemTitle>
                    {t("bots.model.runGuard.subagentBudget")}
                  </SettingItemTitle>
                </SettingItemContent>
                <SettingItemActions>
                  <RunGuardBudgetInput
                    ariaLabel={t("bots.model.runGuard.subagentBudget")}
                    invalid={!parsedRunGuardSubagent.ok}
                    onChange={setRunGuardSubagentK}
                    placeholder={t("bots.model.runGuard.unlimited")}
                    value={runGuardSubagentK}
                  />
                </SettingItemActions>
              </SettingItem>
            </>
          ) : null}
        </SettingGroup>
      </div>
    </div>
  );
}
