import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_RUN_GUARD_SETTINGS } from "@workspace/agent-client";
import type { RunGuardSettings } from "@workspace/agent-client";
import type { ModelRef } from "@workspace/shared/model";
import { useLang } from "@workspace/ui/blocks/lang-provider";
import { Button } from "@workspace/ui/components/button";
import { Input } from "@workspace/ui/components/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { toast } from "@workspace/ui/components/toast";
import { flattenModels, parseModelRef } from "@workspace/ui/lib/models";
import type { ModelOption } from "@workspace/ui/lib/models";
import { client } from "@workspace/ui/lib/orpc";
import {
  formatBudgetK,
  parseBudgetK,
} from "@workspace/ui/lib/run-guard-budget";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { RunGuardBudgetInput } from "../run-guard-budget-input";
import {
  SettingGroup,
  SettingGroupHeader,
  SettingGroupTitle,
  SettingItem,
  SettingItemActions,
  SettingItemContent,
  SettingItemDescription,
  SettingItemTitle,
  SettingSeparator,
} from "./setting-frame";
import { UpdateSettings } from "./update-settings";

/** The value that means "no Approval Judge model: follow the session model". */
const FOLLOW_SESSION_VALUE = "__follow_session__";

export type ApprovalJudgeModelSelectProps = {
  disabled: boolean;
  models: readonly ModelOption[];
  onModelChange: (model: ModelRef | null) => void;
  value: ModelRef | null;
};

/**
 * The Approval Judge model selector.
 */
export function ApprovalJudgeModelSelect({
  disabled,
  models,
  onModelChange,
  value,
}: ApprovalJudgeModelSelectProps) {
  const { t } = useTranslation();
  const items = [
    {
      label: t("settings.general.approvalJudgeModel.followSession"),
      value: FOLLOW_SESSION_VALUE,
    },
    ...models.map((option) => ({
      label: `${option.providerName} · ${option.name}`,
      value: JSON.stringify(option.ref),
    })),
  ];
  const currentValue = value ? JSON.stringify(value) : FOLLOW_SESSION_VALUE;
  const selectionValid = items.some((item) => item.value === currentValue);

  return (
    <Select
      disabled={disabled}
      items={items}
      onValueChange={(nextValue) => {
        if (!nextValue) {
          return;
        }
        onModelChange(parseModelRef(nextValue) ?? null);
      }}
      value={selectionValid ? currentValue : FOLLOW_SESSION_VALUE}
    >
      <SelectTrigger className="w-56 border-none shadow-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger>
        <SelectGroup>
          {items.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

/**
 * Sign another device in.
 *
 * Every device holds its own Access Token. The server mints a Sign-in Ticket and
 * answers with the whole Sign-in Link; this row shows that link. The ticket appears
 * once and is never shown again, and it buys one exchange in ten minutes. Nothing
 * is persisted.
 *
 * @returns One row to mint a link, and the link that was minted.
 */
export function GeneralSettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const langContext = useLang();
  const [link, setLink] = useState<string>();
  const [creating, setCreating] = useState(false);

  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: async () => await client.setting.get(),
  });

  const judgeMutation = useMutation({
    mutationFn: async (approvalJudgeModel: ModelRef | null) =>
      await client.setting.update({ approvalJudgeModel }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
    },
    onError: () => {
      toast.error(t("requestFailed"));
    },
  });

  const savedRunGuard: RunGuardSettings =
    settingsQuery.data?.runGuard ?? DEFAULT_RUN_GUARD_SETTINGS;
  const [mainBudgetK, setMainBudgetK] = useState(() =>
    formatBudgetK(savedRunGuard.mainBudgetTokens)
  );
  const [automationBudgetK, setAutomationBudgetK] = useState(() =>
    formatBudgetK(savedRunGuard.automationBudgetTokens)
  );
  const [subagentBudgetK, setSubagentBudgetK] = useState(() =>
    formatBudgetK(savedRunGuard.subagentBudgetTokens)
  );

  const storedRunGuard = settingsQuery.data?.runGuard;
  useEffect(() => {
    if (!storedRunGuard) {
      return;
    }
    setMainBudgetK(formatBudgetK(storedRunGuard.mainBudgetTokens));
    setAutomationBudgetK(formatBudgetK(storedRunGuard.automationBudgetTokens));
    setSubagentBudgetK(formatBudgetK(storedRunGuard.subagentBudgetTokens));
  }, [storedRunGuard]);

  const parsedMain = parseBudgetK(mainBudgetK);
  const parsedAutomation = parseBudgetK(automationBudgetK);
  const parsedSubagent = parseBudgetK(subagentBudgetK);
  const nextRunGuard: RunGuardSettings | null =
    !parsedMain.ok || !parsedAutomation.ok || !parsedSubagent.ok
      ? null
      : {
          ...savedRunGuard,
          mainBudgetTokens: parsedMain.value,
          automationBudgetTokens: parsedAutomation.value,
          subagentBudgetTokens: parsedSubagent.value,
        };
  const runGuardDirty =
    nextRunGuard !== null &&
    (nextRunGuard.mainBudgetTokens !== savedRunGuard.mainBudgetTokens ||
      nextRunGuard.automationBudgetTokens !==
        savedRunGuard.automationBudgetTokens ||
      nextRunGuard.subagentBudgetTokens !== savedRunGuard.subagentBudgetTokens);

  const runGuardMutation = useMutation({
    mutationFn: async (runGuard: RunGuardSettings) =>
      await client.setting.update({ runGuard }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
    },
    onError: () => {
      toast.error(t("requestFailed"));
    },
  });

  const activeModels = flattenModels(settingsQuery.data?.providers ?? []);

  const items = langContext.langOptions.map((theme) => ({
    label: theme.nativeName,
    value: theme.key,
  }));

  const createLoginLink = async (): Promise<void> => {
    setCreating(true);

    try {
      // The answer carries the whole Sign-in Link: the server knows which origin
      // another device opens, and this document's origin is not it.
      const minted = await client.auth.mintTicket({ name: "" });

      setLink(minted.url);
    } catch {
      toast.error(t("requestFailed"));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="mx-auto flex w-2xl flex-col">
      <SettingGroupHeader>
        <SettingGroupTitle>{t("settings.general.title")}</SettingGroupTitle>
      </SettingGroupHeader>
      <SettingGroup>
        <SettingItem variant="muted">
          <SettingItemContent>
            <SettingItemTitle className="line-clamp-1">
              {t("settings.general.language.title")}
            </SettingItemTitle>
            <SettingItemDescription>
              {t("settings.general.language.description")}
            </SettingItemDescription>
          </SettingItemContent>
          <SettingItemActions>
            <Select
              items={items}
              value={langContext.lang}
              onValueChange={(e) => {
                if (e === "en-US" || e === "zh-CN") {
                  langContext.setLang(e);
                }
              }}
            >
              <SelectTrigger className="w-36 border-none shadow-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger>
                <SelectGroup>
                  {langContext.langOptions.map((lang) => (
                    <SelectItem key={lang.key} value={lang.key}>
                      {lang.nativeName}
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
            <SettingItemTitle className="line-clamp-1">
              {t("settings.general.approvalJudgeModel.title")}
            </SettingItemTitle>
            <SettingItemDescription>
              {t("settings.general.approvalJudgeModel.description")}
            </SettingItemDescription>
          </SettingItemContent>
          <SettingItemActions>
            <ApprovalJudgeModelSelect
              disabled={judgeMutation.isPending}
              models={activeModels}
              onModelChange={(model) => {
                judgeMutation.mutate(model);
              }}
              value={settingsQuery.data?.approvalJudgeModel ?? null}
            />
          </SettingItemActions>
        </SettingItem>
        <SettingSeparator />
        <SettingItem variant="muted">
          <SettingItemContent>
            <SettingItemTitle className="line-clamp-1">
              {t("settings.general.signIn.title")}
            </SettingItemTitle>
            <SettingItemDescription>
              {t("settings.general.signIn.description")}
            </SettingItemDescription>
          </SettingItemContent>
          <SettingItemActions>
            <Button
              disabled={creating}
              onClick={() => {
                void createLoginLink();
              }}
              variant="secondary"
            >
              {creating
                ? t("settings.general.signIn.creating")
                : t("settings.general.signIn.create")}
            </Button>
          </SettingItemActions>
        </SettingItem>
        {link === undefined ? null : (
          <SettingItem variant="muted">
            <SettingItemContent>
              <Input readOnly value={link} />
            </SettingItemContent>
          </SettingItem>
        )}
      </SettingGroup>
      <div className="mt-6">
        <SettingGroupHeader className="flex-row items-center justify-between">
          <SettingGroupTitle>
            {t("settings.general.runGuard.title")}
          </SettingGroupTitle>
          {runGuardDirty && nextRunGuard !== null ? (
            <Button
              disabled={runGuardMutation.isPending}
              loading={runGuardMutation.isPending}
              onClick={() => {
                runGuardMutation.mutate(nextRunGuard);
              }}
              size="sm"
              type="button"
            >
              {t("settings.general.runGuard.save")}
            </Button>
          ) : null}
        </SettingGroupHeader>
        <SettingGroup>
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>
                {t("settings.general.runGuard.mainBudget")}
              </SettingItemTitle>
            </SettingItemContent>
            <SettingItemActions>
              <RunGuardBudgetInput
                ariaLabel={t("settings.general.runGuard.mainBudget")}
                invalid={!parsedMain.ok}
                onChange={setMainBudgetK}
                placeholder={t("settings.general.runGuard.unlimited")}
                value={mainBudgetK}
              />
            </SettingItemActions>
          </SettingItem>
          <SettingSeparator />
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>
                {t("settings.general.runGuard.automationBudget")}
              </SettingItemTitle>
            </SettingItemContent>
            <SettingItemActions>
              <RunGuardBudgetInput
                ariaLabel={t("settings.general.runGuard.automationBudget")}
                invalid={!parsedAutomation.ok}
                onChange={setAutomationBudgetK}
                placeholder={t("settings.general.runGuard.unlimited")}
                value={automationBudgetK}
              />
            </SettingItemActions>
          </SettingItem>
          <SettingSeparator />
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>
                {t("settings.general.runGuard.subagentBudget")}
              </SettingItemTitle>
            </SettingItemContent>
            <SettingItemActions>
              <RunGuardBudgetInput
                ariaLabel={t("settings.general.runGuard.subagentBudget")}
                invalid={!parsedSubagent.ok}
                onChange={setSubagentBudgetK}
                placeholder={t("settings.general.runGuard.unlimited")}
                value={subagentBudgetK}
              />
            </SettingItemActions>
          </SettingItem>
        </SettingGroup>
      </div>
      <UpdateSettings />
    </div>
  );
}
