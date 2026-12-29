import { useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
import { BotAvatar } from "@workspace/ui/blocks/bots/bot-avatar";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@workspace/ui/components/popover";
import { toast } from "@workspace/ui/components/toast";
import { BotIcon } from "@workspace/ui/icons";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { CapabilityAssignmentBot } from "./bot-assignment";

export function useCapabilityBotToggle(options: {
  readonly botQueryKey: string;
  readonly save: (
    targetId: string,
    bot: CapabilityAssignmentBot,
    checked: boolean
  ) => Promise<{
    modeChangedFromAll?: boolean;
  }>;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { botQueryKey } = options;
  const saveRef = useRef(options.save);
  saveRef.current = options.save;
  const [busyBotIds, setBusyBotIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );

  const toggle = useCallback(
    async (
      targetId: string,
      bot: CapabilityAssignmentBot,
      checked: boolean
    ) => {
      setBusyBotIds((prev) => new Set([...prev, bot.id]));
      try {
        const { modeChangedFromAll } = await saveRef.current(
          targetId,
          bot,
          checked
        );
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: ["capability-assignments"],
          }),
          queryClient.invalidateQueries({ queryKey: ["list_bots"] }),
          queryClient.invalidateQueries({ queryKey: ["bot", bot.id] }),
          queryClient.invalidateQueries({
            queryKey: [botQueryKey, bot.id],
          }),
          queryClient.invalidateQueries({
            queryKey: ["listSessionResources"],
          }),
        ]);
        if (modeChangedFromAll) {
          toast({
            description: t("capabilities.bots.convertedFromAll", {
              bot: bot.name,
            }),
            type: "info",
          });
        }
      } catch (error) {
        toast({ description: getErrorMessage(error), type: "error" });
      } finally {
        setBusyBotIds((prev) => {
          const next = new Set(prev);
          next.delete(bot.id);
          return next;
        });
      }
    },
    [botQueryKey, queryClient, t]
  );

  return { busyBotIds, toggle };
}

export type BotAssignmentChecklistProps = {
  readonly bots: readonly CapabilityAssignmentBot[];
  readonly isUsing: (bot: CapabilityAssignmentBot) => boolean;
  readonly isAllMode: (bot: CapabilityAssignmentBot) => boolean;
  readonly busyBotIds?: ReadonlySet<string>;
  readonly onToggle: (bot: CapabilityAssignmentBot, checked: boolean) => void;
};

export function BotAssignmentChecklist({
  bots,
  isUsing,
  isAllMode,
  busyBotIds,
  onToggle,
}: BotAssignmentChecklistProps) {
  const { t } = useTranslation();

  if (bots.length === 0) {
    return (
      <p className="py-2 text-center text-muted-foreground text-xs">
        {t("capabilities.bots.empty")}
      </p>
    );
  }

  return (
    <ul className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
      {bots.map((bot) => {
        const checked = isUsing(bot);
        const allMode = isAllMode(bot);
        const disabled = busyBotIds?.has(bot.id) ?? false;

        return (
          <li key={bot.id}>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-accent">
              <Checkbox
                aria-label={bot.name}
                checked={checked}
                disabled={disabled}
                onCheckedChange={(next) => {
                  onToggle(bot, next === true);
                }}
              />
              <BotAvatar
                avatarPath={bot.avatarPath}
                botId={bot.id}
                name={bot.name}
                size="xs"
              />
              <span className="min-w-0 flex-1 truncate text-sm">
                {bot.name}
              </span>
              {allMode ? (
                <Badge className="shrink-0 font-normal" variant="secondary">
                  {t("capabilities.bots.allMode")}
                </Badge>
              ) : null}
            </label>
          </li>
        );
      })}
    </ul>
  );
}

export type BotAssignmentPopoverProps = BotAssignmentChecklistProps & {
  readonly label?: string;
};

export function BotAssignmentPopover({
  bots,
  isUsing,
  isAllMode,
  busyBotIds,
  onToggle,
  label,
}: BotAssignmentPopoverProps) {
  const { t } = useTranslation();
  const activeCount = bots.filter(isUsing).length;
  const triggerText =
    bots.length > 0 && activeCount === bots.length
      ? t("capabilities.bots.allCount")
      : activeCount === 0
        ? t("capabilities.bots.noneCount")
        : t("capabilities.bots.count", { count: activeCount });

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            aria-label={label ?? triggerText}
            className="h-7 gap-1.5 px-2 text-muted-foreground tabular-nums hover:text-foreground"
            onClick={(event) => {
              event.stopPropagation();
            }}
            size="sm"
            type="button"
            variant="ghost"
          />
        }
      >
        <BotIcon aria-hidden className="size-3.5" />
        <span className="text-xs">{triggerText}</span>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-64"
        onClick={(event) => {
          event.stopPropagation();
        }}
      >
        <PopoverHeader>
          <PopoverTitle className="text-xs text-muted-foreground">
            {t("capabilities.bots.assignTitle")}
          </PopoverTitle>
        </PopoverHeader>
        <BotAssignmentChecklist
          bots={bots}
          busyBotIds={busyBotIds}
          isAllMode={isAllMode}
          isUsing={isUsing}
          onToggle={onToggle}
        />
      </PopoverContent>
    </Popover>
  );
}
