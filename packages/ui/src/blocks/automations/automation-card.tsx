import { BotAvatar } from "@workspace/ui/blocks/bots/bot-avatar";
import { Spinner } from "@workspace/ui/components/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/ui/components/tooltip";
import { CalendarClockIcon, PauseIcon } from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { WaitReviewBadge } from "./automation-wait-review";

export type AutomationCardBot = {
  readonly avatarPath?: string | null;
  readonly botId: string;
  readonly name: string;
  readonly version?: number | string;
};

export type AutomationCardProps = {
  readonly bot: AutomationCardBot;
  readonly controls: ReactNode;
  readonly enabled: boolean;
  readonly focused?: boolean;
  readonly name: string;
  readonly onOpen?: () => void;
  readonly projectName: string | null;
  readonly prompt: string;
  readonly running?: boolean;
  readonly runningLabel?: string;
  readonly schedule: string;
  readonly scheduleState: string;
  readonly waitReview: number;
};

export function AutomationScheduleLine({
  enabled,
  onOpen,
  rule,
  state,
}: {
  readonly enabled: boolean;
  readonly onOpen?: () => void;
  readonly rule: string;
  readonly state: string;
}) {
  const { t } = useTranslation();
  const triggerClassName =
    "relative z-10 flex items-center gap-1.5 rounded-sm text-left text-muted-foreground text-xs focus-visible:outline-1 focus-visible:outline-ring";

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          onOpen === undefined ? (
            <div className={triggerClassName} tabIndex={0} />
          ) : (
            <button
              className={triggerClassName}
              onClick={onOpen}
              type="button"
            />
          )
        }
      >
        {enabled ? (
          <CalendarClockIcon aria-hidden className="size-3.5 shrink-0" />
        ) : (
          <PauseIcon aria-hidden className="size-3.5 shrink-0" />
        )}
        <span className="min-w-0 truncate">
          {rule}
          <span aria-hidden className="mx-1 text-muted-foreground/50">
            →
          </span>
          {state}
        </span>
      </TooltipTrigger>
      <TooltipContent align="start" side="bottom">
        <div className="flex flex-col gap-0.5">
          <span>
            {t("automations.form.recurrence")}: {rule}
          </span>
          <span>
            {t("automations.form.nextRun")}: {state}
          </span>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

export function AutomationCard({
  bot,
  controls,
  enabled,
  focused = false,
  name,
  onOpen,
  projectName,
  prompt,
  running = false,
  runningLabel,
  schedule,
  scheduleState,
  waitReview,
}: AutomationCardProps) {
  const { t } = useTranslation();

  return (
    <article
      className={cn(
        "relative flex h-full flex-col rounded-xl border border-border bg-card p-4 transition-[border-color,box-shadow] hover:border-border-strong hover:shadow-sm",
        onOpen !== undefined && "cursor-pointer"
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <h2 className="min-w-0 flex-1 break-words">
          {onOpen === undefined ? (
            <span className="font-medium text-sm">{name}</span>
          ) : (
            <button
              className={cn(
                "text-left font-medium text-sm after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:outline-1 focus-visible:outline-primary",
                focused && "text-primary"
              )}
              onClick={onOpen}
              type="button"
            >
              {name}
            </button>
          )}
        </h2>
        {running || waitReview > 0 ? (
          <div className="flex shrink-0 items-center gap-2">
            {running ? (
              <span
                aria-label={runningLabel}
                className="inline-flex items-center text-muted-foreground"
                role="status"
                title={runningLabel}
              >
                <Spinner aria-hidden className="size-3" />
              </span>
            ) : null}
            <WaitReviewBadge compact count={waitReview} />
          </div>
        ) : null}
      </div>

      <div className="mt-1.5">
        <AutomationScheduleLine
          enabled={enabled}
          onOpen={onOpen}
          rule={schedule}
          state={scheduleState}
        />
      </div>

      <p className="mt-1 line-clamp-2 break-words text-muted-foreground text-xs leading-5">
        {prompt}
      </p>

      <div className="mt-auto pt-4">
        <div className="flex items-center gap-1.5 text-xs">
          <BotAvatar
            avatarPath={bot.avatarPath}
            botId={bot.botId}
            name={bot.name}
            size="xs"
            version={bot.version}
          />
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {bot.name}
            <span className="text-muted-foreground/60">
              {" · "}
              {projectName ?? t("automations.noProject")}
            </span>
          </span>
          <div className="-mr-1.5 ml-auto flex shrink-0 items-center">
            {controls}
          </div>
        </div>
      </div>
    </article>
  );
}
