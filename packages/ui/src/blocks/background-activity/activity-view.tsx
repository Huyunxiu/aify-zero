/**
 * The dock's depth: the panel view of everything a session runs behind itself.
 *
 * The dock says what runs and stops it; this view holds the long answer. It
 * splits by kind, because a reader asks what the subagents do before asking
 * what wakes the session later. A row carries its own status; a job opens its
 * output under itself. The view owns which job is open, so a job that settles
 * while the reader watches it keeps its log.
 */
import { ActivityIcon, RefreshCwIcon } from "@workspace/ui/icons";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/empty";
import { Skeleton } from "../../components/skeleton";
import {
  JobActivityRow,
  SubagentActivityRow,
  TimerActivityRow,
} from "./activity-rows";
import { useBackgroundActivity } from "./context";

export function ActivityView() {
  const { t } = useTranslation();
  const { loaded, counts, groups, controls, openJobOutput, refresh } =
    useBackgroundActivity();
  const [openJobId, setOpenJobId] = React.useState<string>();

  const toggleJob = (jobId: string): void => {
    setOpenJobId((current) => (current === jobId ? undefined : jobId));
  };

  const empty =
    groups.subagents.length === 0 &&
    groups.jobs.length === 0 &&
    groups.timers.length === 0;

  return (
    // The panel is one column of a resizable surface. A job label and a log
    // path are long and have no spaces, so the view holds its inline size: the
    // text clips inside the column instead of widening the window.
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden [contain:inline-size]">
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b px-3">
        <span className="flex items-center gap-2 text-muted-foreground text-xs tabular-nums">
          <ActivityIcon className="size-3.5" />
          {t("backgroundActivity.activeCount", { count: counts.active })}
        </span>
        <Button
          aria-label={t("backgroundActivity.refresh")}
          onClick={refresh}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <RefreshCwIcon className="size-3.5" />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loaded && empty ? (
          <Empty className="h-full border-0">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ActivityIcon />
              </EmptyMedia>
              <EmptyTitle>{t("backgroundActivity.empty")}</EmptyTitle>
              <EmptyDescription>
                {t("backgroundActivity.emptyHint")}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : null}

        {!loaded ? (
          <div className="flex flex-col gap-2 p-3">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-2/3" />
          </div>
        ) : null}

        {groups.subagents.length > 0 ? (
          <section>
            <SectionHeader
              count={groups.subagents.length}
              title={t("backgroundActivity.groups.subagents")}
            />
            <ul>
              {groups.subagents.map(({ item }) => (
                <SubagentActivityRow
                  controls={controls}
                  item={item}
                  key={`subagent:${item.sessionId}`}
                />
              ))}
            </ul>
          </section>
        ) : null}

        {groups.jobs.length > 0 ? (
          <section>
            <SectionHeader
              count={groups.jobs.length}
              title={t("backgroundActivity.groups.jobs")}
            />
            <ul>
              {groups.jobs.map(({ item }) => (
                <JobActivityRow
                  controls={controls}
                  expanded={openJobId === item.id}
                  item={item}
                  key={`job:${item.id}`}
                  onToggle={toggleJob}
                  openJobOutput={openJobOutput}
                />
              ))}
            </ul>
          </section>
        ) : null}

        {groups.timers.length > 0 ? (
          <section className="pb-3">
            <SectionHeader
              count={groups.timers.length}
              title={t("backgroundActivity.groups.timers")}
            />
            <ul>
              {groups.timers.map(({ item }) => (
                <TimerActivityRow
                  controls={controls}
                  item={item}
                  key={`timer:${item.id}`}
                />
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}

function SectionHeader({
  count,
  title,
}: {
  readonly count: number;
  readonly title: string;
}) {
  return (
    <div className="flex items-center justify-between px-3 pt-3 pb-1.5">
      <span className="font-medium text-muted-foreground text-xs">{title}</span>
      <span className="text-muted-foreground/70 text-xs tabular-nums">
        {count}
      </span>
    </div>
  );
}
