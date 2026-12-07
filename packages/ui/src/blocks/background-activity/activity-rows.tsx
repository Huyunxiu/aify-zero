/**
 * One row of background activity, shared by the panel's lists.
 *
 * A row is one line: the status mark, the identity, the quiet measurement, and
 * the one quiet action that ends the unit. The status is the mark alone; a
 * word for it stays for a screen reader. The list is already split by kind, so
 * a row does not repeat the kind. A `Job` row opens its output under itself.
 */
import type {
  BackgroundJobItem,
  BackgroundSubagentItem,
  BackgroundTimerItem,
} from "@workspace/agent-client";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { useSubagentAddress } from "../../hooks/use-subagent-address";
import {
  isActiveJobStatus,
  isActiveSubagentStatus,
} from "../../lib/background-activity";
import { cn } from "../../lib/utils";
import { BotAvatar } from "../bot-avatar";
import { SessionStatus } from "../session-status";
import {
  DueText,
  ElapsedText,
  JobMark,
  SettledText,
  StopAction,
  TimerMark,
} from "./activity-parts";
import {
  formatClock,
  JOB_STATUS_LABEL_KEYS,
  TIMER_KIND_LABEL_KEYS,
} from "./format";
import { JobOutputPane } from "./job-output-pane";
import type { BackgroundActivityControls } from "./use-activity-actions";
import type { OpenJobOutput } from "./use-job-output";

/** The panel's row shape: the same wash the popover rows wear. */
const ROW_CLASS =
  "flex min-w-0 items-center gap-2.5 overflow-hidden rounded-md px-2 py-2 transition-colors duration-100 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent motion-reduce:transition-none";

/** One row of a list: a mark, one line of identity, and the quiet actions. */
function Row({ children }: { readonly children: React.ReactNode }) {
  return <li className={cn("mx-1", ROW_CLASS)}>{children}</li>;
}

export function SubagentActivityRow({
  controls,
  item,
}: {
  readonly controls: BackgroundActivityControls;
  readonly item: BackgroundSubagentItem;
}) {
  const { t } = useTranslation();
  const { select } = useSubagentAddress();
  const active = isActiveSubagentStatus(item.status);

  return (
    <Row>
      <SessionStatus status={item.status} />
      <button
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        onClick={() => select(item.sessionId)}
        type="button"
      >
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
      </button>
      <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
        {active ? (
          <ElapsedText startedAt={item.runningSince ?? item.createdAt} />
        ) : (
          <SettledText at={item.updatedAt} />
        )}
      </span>
      {active ? (
        <StopAction
          confirmLabel={t("backgroundActivity.actions.stopSubagentConfirm")}
          label={t("backgroundActivity.actions.stopSubagent")}
          onConfirm={() => controls.stopSubagent(item)}
          pending={controls.pending.has(`subagent:${item.sessionId}`)}
        />
      ) : null}
    </Row>
  );
}

export function JobActivityRow({
  controls,
  item,
  openJobOutput,
  expanded: expandedProp,
  onToggle,
}: {
  readonly controls: BackgroundActivityControls;
  readonly item: BackgroundJobItem;
  readonly openJobOutput: OpenJobOutput;
  /**
   * Whether the output shows under the row.
   *
   * A view that passes this keeps the answer outside the row, so a job that
   * settles while its log is read does not fold the log away.
   */
  readonly expanded?: boolean;
  readonly onToggle?: (jobId: string) => void;
}) {
  const { t } = useTranslation();
  const [visible, setVisible] = React.useState(false);
  const active = isActiveJobStatus(item.status);
  const expanded = expandedProp ?? visible;
  const ranFor =
    item.finishedAt === undefined
      ? undefined
      : item.finishedAt - item.startedAt;

  return (
    <li className="flex flex-col">
      <div className={cn("mx-1", ROW_CLASS)}>
        <JobMark status={item.status} />
        <button
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          onClick={() => {
            if (onToggle === undefined) {
              setVisible((current) => !current);
              return;
            }

            onToggle(item.id);
          }}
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
      {expanded ? (
        <JobOutputPane
          className="ms-7 me-3 my-1"
          job={item}
          maxHeightClassName="max-h-64"
          open={openJobOutput}
        />
      ) : null}
    </li>
  );
}

export function TimerActivityRow({
  controls,
  item,
}: {
  readonly controls: BackgroundActivityControls;
  readonly item: BackgroundTimerItem;
}) {
  const { t } = useTranslation();

  return (
    <Row>
      <TimerMark dueSoon={item.dueAt - Date.now() < 60_000} />
      <span className="min-w-0 flex-1 truncate text-sm">{item.note}</span>
      <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground text-xs">
        <span className="text-muted-foreground/70">
          {t(TIMER_KIND_LABEL_KEYS[item.kind])}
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
    </Row>
  );
}
