import { useQuery } from "@tanstack/react-query";
import { BOT_GLOBAL_SKILLS_MODES } from "@workspace/agent-client";
import type {
  BotGlobalSkillsMode,
  SkillDiagnostic,
} from "@workspace/agent-client";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { toast } from "@workspace/ui/components/toast";
import {
  FolderOpenIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "@workspace/ui/icons";
import { openLocalPath } from "@workspace/ui/lib/desktop";
import { client } from "@workspace/ui/lib/orpc";
import { Fragment } from "react";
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
} from "../settings/setting-frame";
import { useBotSettings } from "./bot-settings-context";

/**
 * What the scan found wrong with a skill, as one line under its name.
 *
 * The server sends a code and the value that explains it; the sentence is
 * translated here, so a problem reads in the language of the screen.
 */
function SkillProblems({
  diagnostics,
}: {
  diagnostics: readonly SkillDiagnostic[] | undefined;
}) {
  const { t } = useTranslation();

  if (!diagnostics || diagnostics.length === 0) {
    return null;
  }

  return (
    <span className="flex items-center gap-1 text-muted-foreground text-xs">
      <TriangleAlertIcon className="size-3" />
      {diagnostics.map((diagnostic) => (
        <span
          key={`${diagnostic.code}:${diagnostic.name ?? ""}`}
          title={diagnostic.detail}
        >
          {diagnostic.name ? `${diagnostic.name}: ` : ""}
          {t(`bots.skills.diagnostics.${diagnostic.code}`)}
        </span>
      ))}
    </span>
  );
}

export function BotSkillsSection() {
  const { bot, isSaving, onUpdate } = useBotSettings();
  const { t } = useTranslation();

  const skillsQuery = useQuery({
    queryKey: ["bot-skills", bot.id],
    queryFn: async () => await client.bot.listSkills({ botId: bot.id }),
  });

  const botSkills = skillsQuery.data?.botSkills ?? [];
  const globalSkills = skillsQuery.data?.globalSkills ?? [];
  const disabledGlobalSet = new Set(skillsQuery.data?.disabledGlobalSkills);
  const skillsDir = skillsQuery.data?.skillsDir ?? bot.skillsDir;
  const scanDiagnostics = skillsQuery.data?.diagnostics ?? [];
  const problemCount =
    scanDiagnostics.length +
    botSkills.reduce(
      (total, skill) => total + (skill.diagnostics?.length ?? 0),
      0
    );

  const selectedSet = new Set(bot.skills.globalNames);

  const setGlobalMode = (mode: BotGlobalSkillsMode) => {
    void onUpdate({
      skills: { ...bot.skills, globalMode: mode },
    });
  };

  const toggleGlobalSkill = (name: string, checked: boolean) => {
    const next = new Set(bot.skills.globalNames);
    if (checked) {
      next.add(name);
    } else {
      next.delete(name);
    }
    void onUpdate({
      skills: {
        ...bot.skills,
        globalMode: "selected",
        globalNames: [...next].toSorted(),
      },
    });
  };

  const openSkillsFolder = async () => {
    const outcome = await openLocalPath(skillsDir);
    if (outcome === "copied") {
      toast(t("bots.paths.copied"), {
        description: skillsDir,
      });
    }
  };

  return (
    <div className="mx-auto flex w-2xl flex-col gap-6">
      <div>
        <SettingGroupHeader>
          <SettingGroupTitle>{t("bots.sections.skills")}</SettingGroupTitle>
        </SettingGroupHeader>

        <SettingGroup>
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>
                {t("bots.skills.globalTitle")}
              </SettingItemTitle>
            </SettingItemContent>
            <SettingItemActions>
              <SegmentedControl size="sm">
                {BOT_GLOBAL_SKILLS_MODES.map((mode) => (
                  <SegmentedControlItem
                    key={mode}
                    aria-pressed={bot.skills.globalMode === mode}
                    data-checked={
                      bot.skills.globalMode === mode ? "" : undefined
                    }
                    disabled={isSaving}
                    onClick={() => {
                      setGlobalMode(mode);
                    }}
                  >
                    {t(`bots.skills.modes.${mode}`)}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </SettingItemActions>
          </SettingItem>

          {bot.skills.globalMode === "selected" ? (
            <>
              <SettingSeparator />
              {globalSkills.length === 0 ? (
                <div className="flex h-16 items-center justify-center text-muted-foreground text-sm">
                  {t("bots.skills.noGlobalSkills")}
                </div>
              ) : (
                globalSkills.map((skill, index) => (
                  <Fragment key={skill.name}>
                    {index > 0 ? <SettingSeparator /> : null}
                    <SettingItem variant="muted">
                      <SettingItemContent className="min-w-0">
                        <SettingItemTitle>
                          <span>{skill.name}</span>
                          {disabledGlobalSet.has(skill.name) ? (
                            <Badge className="font-normal" variant="outline">
                              {t("bots.skills.globallyDisabled")}
                            </Badge>
                          ) : null}
                        </SettingItemTitle>
                        {skill.description ? (
                          <SettingItemDescription>
                            {skill.description}
                          </SettingItemDescription>
                        ) : null}
                        <SkillProblems diagnostics={skill.diagnostics} />
                      </SettingItemContent>
                      <SettingItemActions>
                        <Checkbox
                          aria-label={skill.name}
                          checked={selectedSet.has(skill.name)}
                          disabled={isSaving}
                          onCheckedChange={(checked) => {
                            toggleGlobalSkill(skill.name, checked === true);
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

      <div>
        <SettingGroupHeader className="flex-row items-center justify-between">
          <SettingGroupTitle className="text-base">
            {t("bots.skills.privateTitle")}
            {problemCount > 0 ? (
              <span className="ml-2 font-normal text-muted-foreground text-xs">
                {t("bots.skills.diagnostics.count", { count: problemCount })}
              </span>
            ) : null}
          </SettingGroupTitle>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={skillsQuery.isFetching}
              onClick={() => {
                void skillsQuery.refetch();
              }}
            >
              <RefreshCwIcon />
              {t("bots.skills.refresh")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void openSkillsFolder();
              }}
            >
              <FolderOpenIcon />
              {t("bots.paths.openFolder")}
            </Button>
          </div>
        </SettingGroupHeader>

        <SettingGroup>
          {botSkills.length === 0 ? (
            <div className="flex min-h-20 flex-col items-center justify-center gap-1 px-4 py-3 text-center text-muted-foreground text-sm">
              <span>{t("bots.skills.noPrivateSkills")}</span>
              <span className="font-mono text-xs">{skillsDir}</span>
            </div>
          ) : (
            botSkills.map((skill, index) => (
              <Fragment key={skill.location}>
                {index > 0 ? <SettingSeparator /> : null}
                <SettingItem variant="muted">
                  <SettingItemContent className="min-w-0">
                    <SettingItemTitle>{skill.name}</SettingItemTitle>
                    {skill.description ? (
                      <SettingItemDescription>
                        {skill.description}
                      </SettingItemDescription>
                    ) : null}
                    <SkillProblems diagnostics={skill.diagnostics} />
                  </SettingItemContent>
                </SettingItem>
              </Fragment>
            ))
          )}
        </SettingGroup>
      </div>
    </div>
  );
}
