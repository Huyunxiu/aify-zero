/**
 * The dock: the row above the Composer that says what runs behind the session.
 *
 * One chip for each kind opens the units of that kind in a popover, where a
 * reader can stop a unit or read the short output of a job. The row exists only
 * while something runs. A job that needs a long log opens the panel's
 * `Activity View` from the action at the end of the row.
 */
import type {
  BackgroundJobItem,
  BackgroundSubagentItem,
  BackgroundTimerItem,
} from "@workspace/agent-client";
import {
  ActivityIcon,
  AlertTriangleIcon,
  BotIcon,
  SquareActivityIcon,
} from "@workspace/ui/icons";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "../../components/popover";
import {
  backgroundActivityCounts,
  isActiveJobStatus,
  listActiveActivities,
} from "../../lib/session/background-activity";
import { BotAvatar } from "../bots/bot-avatar";
import { SessionStatus } from "../session/session-status";
import {
  DueText,
  ElapsedText,
  JobMark,
  StopAction,
  TimerMark,
} from "./activity-parts";
import { useBackgroundActivity } from "./context";
import {
  formatClock,
  JOB_STATUS_LABEL_KEYS,
  TIMER_KIND_LABEL_KEY,
} from "./format";
import { JobOutputPane } from "./job-output-pane";
import { RunProgressBar } from "./run-progress-bar";
import type { BackgroundActivityControls } from "./use-activity-actions";
import type { OpenJobOutput } from "./use-job-output";

const CHIP_CLASS =
  "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-border/70 bg-muted/50 px-2.5 text-muted-foreground text-xs transition-[transform,background-color,border-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground motion-reduce:transition-none motion-reduce:transform-none";

const POPOVER_CLASS = "w-120 p-0 shadow-xs";

/** Room for several rows of one kind before the list scrolls. */
const LIST_CLASS = "max-h-104 overflow-y-auto p-1";

/** One row of the popover: the whole row is the target and carries the wash. */
const ROW_CLASS =
  "flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 transition-colors duration-100 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent motion-reduce:transition-none";

/** The clickable part of a row: everything except the stop control. */
const ROW_BUTTON_CLASS =
  "flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md text-left";

export function ActivityDock() {
  const { t } = useTranslation();
  const {
    activities,
    controls,
    openJobOutput,
    openPanel,
    runProgress,
    selectSubagent,
  } = useBackgroundActivity();
  const [subagentsOpen, setSubagentsOpen] = React.useState(false);
  const activeProgress =
    runProgress?.phase === "active" ? runProgress : undefined;
  const counts =
    activities === undefined
      ? { active: 0, jobs: 0, subagents: 0, timers: 0 }
      : backgroundActivityCounts(activities);
  const active =
    activities === undefined ? [] : listActiveActivities(activities);
  const subagents = active.filter(
    (entry): entry is { kind: "subagent"; item: BackgroundSubagentItem } =>
      entry.kind === "subagent"
  );
  const jobs = active.filter(
    (entry): entry is { kind: "job"; item: BackgroundJobItem } =>
      entry.kind === "job"
  );
  const timers = active.filter(
    (entry): entry is { kind: "timer"; item: BackgroundTimerItem } =>
      entry.kind === "timer"
  );
  // A child that waits on a decision is not working: the chip marks it, so the
  // row does not read like one more unit that runs on its own.
  const waiting = subagents.filter(
    (entry) => entry.item.status === "wait_review"
  ).length;

  if (counts.active === 0 && activeProgress === undefined) {
    return null;
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {activeProgress === undefined ? null : (
        <RunProgressBar progress={activeProgress} />
      )}
      {counts.active > 0 ? (
        <div className="flex min-w-0 items-center gap-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
            {subagents.length > 0 ? (
              <Popover onOpenChange={setSubagentsOpen} open={subagentsOpen}>
                <PopoverTrigger
                  render={
                    <button
                      aria-label={
                        waiting === 0
                          ? t("backgroundActivity.counts.subagent", {
                              count: subagents.length,
                            })
                          : t("backgroundActivity.counts.subagentWaiting", {
                              count: subagents.length,
                            })
                      }
                      className={CHIP_CLASS}
                      type="button"
                    />
                  }
                >
                  <BotIcon className="size-3.5" />
                  <span>
                    {t("backgroundActivity.counts.subagent", {
                      count: subagents.length,
                    })}
                  </span>
                  {waiting === 0 ? null : (
                    // The triangle is the shape; the chip's name carries the word,
                    // so a reader who cannot see either still learns it waits.
                    <AlertTriangleIcon
                      aria-hidden
                      className="size-3.5 text-warning"
                    />
                  )}
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  className={POPOVER_CLASS}
                  side="top"
                >
                  <PopoverTitle className="sr-only">
                    {t("backgroundActivity.counts.subagent", {
                      count: subagents.length,
                    })}
                  </PopoverTitle>
                  <ul className={LIST_CLASS}>
                    {subagents.map(({ item }) => (
                      <SubagentRow
                        controls={controls}
                        item={item}
                        key={item.sessionId}
                        onOpened={() => setSubagentsOpen(false)}
                        onSelect={selectSubagent}
                      />
                    ))}
                  </ul>
                </PopoverContent>
              </Popover>
            ) : null}

            {jobs.length > 0 ? (
              <Popover>
                <PopoverTrigger
                  render={
                    <button
                      aria-label={
                        jobs.length === 1
                          ? jobs[0]!.item.label || jobs[0]!.item.kind
                          : t("backgroundActivity.counts.job", {
                              count: jobs.length,
                            })
                      }
                      className={CHIP_CLASS}
                      title={
                        jobs.length === 1 ? jobs[0]?.item.label : undefined
                      }
                      type="button"
                    />
                  }
                >
                  <SquareActivityIcon className="size-3.5" />
                  <span className="max-w-40 truncate">
                    {jobs.length === 1
                      ? jobs[0]!.item.kind
                      : t("backgroundActivity.counts.job", {
                          count: jobs.length,
                        })}
                  </span>
                  {jobs.length === 1 ? (
                    <ElapsedText
                      className="text-muted-foreground/70"
                      startedAt={jobs[0]!.item.startedAt}
                    />
                  ) : null}
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  className={POPOVER_CLASS}
                  side="top"
                >
                  <PopoverTitle className="sr-only">
                    {jobs.length === 1
                      ? jobs[0]!.item.label || jobs[0]!.item.kind
                      : t("backgroundActivity.counts.job", {
                          count: jobs.length,
                        })}
                  </PopoverTitle>
                  <ul className={LIST_CLASS}>
                    {jobs.map(({ item }) => (
                      <JobRow
                        controls={controls}
                        item={item}
                        key={item.id}
                        openJobOutput={openJobOutput}
                      />
                    ))}
                  </ul>
                </PopoverContent>
              </Popover>
            ) : null}

            {timers.length > 0 ? (
              <Popover>
                <PopoverTrigger
                  render={
                    <button
                      aria-label={t("backgroundActivity.counts.timer", {
                        count: timers.length,
                      })}
                      className={CHIP_CLASS}
                      type="button"
                    />
                  }
                >
                  <TimerMark />
                  <DueText dueAt={timers[0]!.item.dueAt} />
                  {timers.length > 1 ? (
                    <span className="text-muted-foreground/70">
                      +{timers.length - 1}
                    </span>
                  ) : null}
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  className={POPOVER_CLASS}
                  side="top"
                >
                  <PopoverTitle className="sr-only">
                    {t("backgroundActivity.counts.timer", {
                      count: timers.length,
                    })}
                  </PopoverTitle>
                  <ul className={LIST_CLASS}>
                    {timers.map(({ item }) => (
                      <TimerRow controls={controls} item={item} key={item.id} />
                    ))}
                  </ul>
                </PopoverContent>
              </Popover>
            ) : null}
          </div>
          <Button
            aria-label={t("backgroundActivity.openInPanel")}
            className="shrink-0"
            onClick={openPanel}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <ActivityIcon className="size-3.5" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function SubagentRow({
  controls,
  item,
  onOpened,
  onSelect,
}: {
  readonly controls: BackgroundActivityControls;
  readonly item: BackgroundSubagentItem;
  readonly onOpened: () => void;
  /** Names the subagent in the address, so the panel draws its view. */
  readonly onSelect: (subagentSessionId: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <li className={ROW_CLASS}>
      <button
        className={ROW_BUTTON_CLASS}
        onClick={() => {
          onOpened();
          onSelect(item.sessionId);
        }}
        type="button"
      >
        <SessionStatus status={item.status} />
        <span className="shrink-0 text-sm">{item.name}</span>
        {item.delegateBot ? (
          <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground/70 text-xs">
            <BotAvatar
              avatarPath={item.delegateBot.avatarPath}
              botId={item.delegateBot.id}
              name={item.delegateBot.name}
              size="xs"
            />
            {item.delegateBot.name}
          </span>
        ) : (
          <span className="shrink-0 text-muted-foreground/70 text-xs">
            {item.subagentType}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
          {item.description}
        </span>
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
          <ElapsedText startedAt={item.runningSince ?? item.createdAt} />
        </span>
      </button>
      <StopAction
        confirmLabel={t("backgroundActivity.actions.stopSubagentConfirm")}
        label={t("backgroundActivity.actions.stopSubagent")}
        onConfirm={() => controls.stopSubagent(item)}
        pending={controls.pending.has(`subagent:${item.sessionId}`)}
      />
    </li>
  );
}

function JobRow({
  controls,
  item,
  openJobOutput,
}: {
  readonly controls: BackgroundActivityControls;
  readonly item: BackgroundJobItem;
  readonly openJobOutput: OpenJobOutput;
}) {
  const { t } = useTranslation();
  const [visible, setVisible] = React.useState(false);
  const active = isActiveJobStatus(item.status);
  const ranFor =
    item.finishedAt === undefined
      ? undefined
      : item.finishedAt - item.startedAt;

  return (
    <li className="flex flex-col">
      <div className={ROW_CLASS}>
        <JobMark status={item.status} />
        <button
          aria-expanded={visible}
          className={ROW_BUTTON_CLASS}
          onClick={() => setVisible((current) => !current)}
          type="button"
        >
          <span className="sr-only">
            {t(JOB_STATUS_LABEL_KEYS[item.status])}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm" title={item.label}>
            {item.label || item.kind}
          </span>
          <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground text-xs tabular-nums">
            {active ? (
              <ElapsedText startedAt={item.startedAt} />
            ) : ranFor === undefined ? null : (
              <span>{formatClock(ranFor)}</span>
            )}
            {item.progress === undefined ? null : (
              <>
                <span aria-hidden>·</span>
                <span>{item.progress}</span>
              </>
            )}
          </span>
        </button>
        {active ? (
          <StopAction
            confirmLabel={t("backgroundActivity.actions.killJobConfirm")}
            label={t("backgroundActivity.actions.killJob")}
            onConfirm={() => controls.killJob(item)}
            pending={controls.pending.has(`job:${item.id}`)}
          />
        ) : null}
      </div>
      {visible ? (
        <JobOutputPane
          className="ms-[22px] me-2 my-1"
          job={item}
          open={openJobOutput}
        />
      ) : null}
    </li>
  );
}

function TimerRow({
  controls,
  item,
}: {
  readonly controls: BackgroundActivityControls;
  readonly item: BackgroundTimerItem;
}) {
  const { t } = useTranslation();

  return (
    <li className={ROW_CLASS}>
      <TimerMark dueSoon={item.dueAt - Date.now() < 60_000} />
      <span className="min-w-0 flex-1 truncate text-sm">{item.note}</span>
      <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground text-xs">
        <span className="text-muted-foreground/70">
          {t(TIMER_KIND_LABEL_KEY)}
        </span>
        <span aria-hidden>·</span>
        <DueText dueAt={item.dueAt} />
      </span>
      <StopAction
        confirmLabel={t("backgroundActivity.actions.cancelTimerConfirm")}
        label={t("backgroundActivity.actions.cancelTimer")}
        onConfirm={() => controls.cancelTimer(item)}
        pending={controls.pending.has(`timer:${item.id}`)}
      />
    </li>
  );
}
