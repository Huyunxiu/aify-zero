import type { SkillDiagnostic, SkillMetadata } from "@workspace/agent-client";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Switch } from "@workspace/ui/components/switch";
import { toast } from "@workspace/ui/components/toast";
import { FolderOpenIcon, TriangleAlertIcon } from "@workspace/ui/icons";
import { openLocalPath } from "@workspace/ui/lib/desktop";
import { useTranslation } from "react-i18next";

import { isBotUsingGlobalSkill } from "./bot-assignment";
import type { CapabilityAssignmentBot } from "./bot-assignment";
import { BotAssignmentChecklist } from "./bot-assignment-popover";

export type CapabilitySkillOrigin =
  | { readonly kind: "host"; readonly dir: string }
  | { readonly kind: "builtin" };

export type CapabilitySkillRow = {
  readonly name: string;
  readonly description: string;
  readonly content: string;
  readonly location: string;
  readonly dirPath: string;
  readonly origin: CapabilitySkillOrigin;
  readonly enabled: boolean;
  readonly toggleable: boolean;
  readonly overriddenBy?: { readonly kind: "host"; readonly dir: string };
  readonly diagnostics?: readonly SkillDiagnostic[];
  readonly metadata: SkillMetadata;
};

export type SkillDetailDialogProps = {
  readonly skill: CapabilitySkillRow | null;
  readonly bots: readonly CapabilityAssignmentBot[];
  readonly busyBotId?: string | null;
  readonly isToggling?: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onToggleEnabled: (name: string, enabled: boolean) => void;
  readonly onToggleBot: (
    skillName: string,
    bot: CapabilityAssignmentBot,
    checked: boolean
  ) => void;
};

/** Inspect one global or Built-in Skill: origin, path, diagnostics, body, and Bot assignment. */
export function SkillDetailDialog({
  skill,
  bots,
  busyBotId,
  isToggling = false,
  onOpenChange,
  onToggleEnabled,
  onToggleBot,
}: SkillDetailDialogProps) {
  const { t } = useTranslation();

  const openFolder = async () => {
    if (skill === null) {
      return;
    }
    const outcome = await openLocalPath(skill.dirPath);
    if (outcome === "copied") {
      toast(t("bots.paths.copied"), { description: skill.dirPath });
    }
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={skill !== null}>
      {skill === null ? null : (
        <DialogContent className="max-h-[85vh] overflow-hidden" size="large">
          <DialogHeader>
            <div className="flex items-start justify-between gap-4 pr-6">
              <div className="min-w-0">
                <DialogTitle className="flex flex-wrap items-center gap-2">
                  <span>{skill.name}</span>
                  <Badge variant="secondary">
                    {skill.origin.kind === "builtin"
                      ? t("capabilities.skills.originBuiltin")
                      : skill.origin.dir}
                  </Badge>
                </DialogTitle>
                {skill.description ? (
                  <DialogDescription className="mt-1">
                    {skill.description}
                  </DialogDescription>
                ) : null}
              </div>

              {skill.toggleable ? (
                <Switch
                  aria-label={`${t("capabilities.skills.enabled")} ${skill.name}`}
                  checked={skill.enabled}
                  disabled={isToggling}
                  onCheckedChange={(checked) => {
                    onToggleEnabled(skill.name, checked);
                  }}
                />
              ) : (
                <Badge className="shrink-0 font-normal" variant="outline">
                  {t("capabilities.skills.alwaysOn")}
                </Badge>
              )}
            </div>
          </DialogHeader>

          <div className="scroll-fade -mx-4 flex max-h-[62vh] flex-col gap-5 overflow-y-auto px-4 pb-1">
            {skill.origin.kind === "host" ? (
              <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-muted px-3 py-2">
                <span className="min-w-0 truncate font-mono text-muted-foreground text-xs">
                  {skill.location}
                </span>
                <Button
                  className="shrink-0"
                  onClick={() => {
                    void openFolder();
                  }}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <FolderOpenIcon />
                  {t("capabilities.skills.openFolder")}
                </Button>
              </div>
            ) : null}

            {skill.overriddenBy ? (
              <div className="flex items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-warning text-xs">
                <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
                <span>
                  {t("capabilities.skills.overriddenBy", {
                    dir: skill.overriddenBy.dir,
                  })}
                </span>
              </div>
            ) : null}

            {skill.diagnostics && skill.diagnostics.length > 0 ? (
              <div className="flex flex-col gap-1 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-warning text-xs">
                {skill.diagnostics.map((diagnostic) => (
                  <div
                    className="flex items-center gap-1.5"
                    key={`${diagnostic.code}:${diagnostic.name ?? ""}:${diagnostic.detail ?? ""}`}
                  >
                    <TriangleAlertIcon
                      aria-hidden
                      className="size-3.5 shrink-0"
                    />
                    <span>
                      {diagnostic.name ? `${diagnostic.name}: ` : ""}
                      {t(`bots.skills.diagnostics.${diagnostic.code}`)}
                      {diagnostic.detail ? ` (${diagnostic.detail})` : ""}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}

            <section className="flex flex-col gap-2">
              <h3 className="font-medium text-muted-foreground text-xs">
                {t("capabilities.bots.assignTitle")}
              </h3>
              {skill.origin.kind === "builtin" ? (
                <p className="text-muted-foreground text-xs">
                  {t("capabilities.skills.builtinAppliesAll")}
                </p>
              ) : (
                <div className="rounded-md border border-border bg-card p-1.5">
                  <BotAssignmentChecklist
                    bots={bots}
                    busyBotId={busyBotId}
                    isAllMode={(bot) => bot.skills.globalMode === "all"}
                    isUsing={(bot) =>
                      isBotUsingGlobalSkill(bot.skills, skill.name)
                    }
                    onToggle={(bot, checked) => {
                      onToggleBot(skill.name, bot, checked);
                    }}
                  />
                </div>
              )}
            </section>

            <section className="flex flex-col gap-2">
              <h3 className="font-medium text-muted-foreground text-xs">
                {t("capabilities.skills.contentTitle")}
              </h3>
              <pre
                className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted p-3 font-mono text-foreground text-xs leading-relaxed"
                data-part="code-block"
              >
                {skill.content.trim() || t("capabilities.skills.emptyContent")}
              </pre>
            </section>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
