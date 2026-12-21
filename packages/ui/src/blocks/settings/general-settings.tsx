import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { useState } from "react";
import { useTranslation } from "react-i18next";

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
              size="sm"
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
      <UpdateSettings />
    </div>
  );
}
