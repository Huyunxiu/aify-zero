/**
 * The small pieces every background activity surface shares: the mark of one
 * unit, the two-step stop, and the clocks.
 *
 * A stop needs two presses because it ends work the reader cannot restart by
 * hand. The first press only arms the control, and the arm falls away after a
 * few seconds so a stray press cannot finish the job later.
 */
import type {
  JobStatus,
  SessionStatus as SessionStatusValue,
} from "@workspace/agent-client";
import { ClockIcon } from "@workspace/ui/icons";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/button";
import { useElapsedMs } from "../../hooks/use-elapsed-ms";
import { DEFAULT_LANG, isLang } from "../../i18n";
import { cn } from "../../lib/utils";
import { SessionStatus } from "../session/session-status";
import { formatClock, formatCountdown, formatSettledAt } from "./format";

/** How long an armed stop waits for its second press. */
const ARM_TIMEOUT_MS = 4000;

/**
 * The compact single-line surface that the folded stack shares.
 *
 * A folded Subagent Approval Bar, a collapsed Run Progress bar, and the
 * Background Dock chips use it so that their compact state reads as one family.
 */
export const COMPACT_ROW_CLASS =
  "flex h-8 min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-2.5 text-start text-muted-foreground text-xs transition-colors duration-150 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground motion-reduce:transition-none";

/**
 * The danger fill, worn on hover and held while armed.
 *
 * `text-primary-foreground` is the ink every filled button in the palette
 * already uses, so it stays white in both themes.
 */
const STOP_CLASS =
  "hover:bg-destructive hover:text-primary-foreground aria-expanded:bg-destructive aria-expanded:text-primary-foreground";

/**
 * A job state in the mark vocabulary every other status uses.
 *
 * A running unit spins, a settled one shows what happened to it, and a
 * cancellation waiting to land reads as "held", which is what a job being
 * stopped is.
 */
const JOB_MARK_STATUS: Record<JobStatus, SessionStatusValue> = {
  running: "running",
  stopping: "wait_review",
  completed: "done",
  killed: "canceled",
  failed: "error",
};

/**
 * The mark of one `Job`.
 *
 * It is the session mark, not a second family: the row already tells a screen
 * reader what the state is, so the shape stays decorative here.
 */
export function JobMark({
  className,
  status,
}: {
  readonly className?: string;
  readonly status: JobStatus;
}) {
  return (
    <SessionStatus
      aria-hidden
      className={cn("size-3.5", className)}
      status={JOB_MARK_STATUS[status]}
    />
  );
}

/** A timer's mark; it warms up when the timer is close to due. */
export function TimerMark({
  className,
  dueSoon,
}: {
  readonly className?: string;
  readonly dueSoon?: boolean;
}) {
  return (
    <ClockIcon
      className={cn(
        "size-3.5 shrink-0",
        dueSoon ? "text-warning" : "text-muted-foreground",
        className
      )}
    />
  );
}

export type StopActionProps = {
  readonly className?: string;
  readonly confirmLabel: string;
  readonly disabled?: boolean;
  readonly label: string;
  readonly onConfirm: () => void;
  readonly pending?: boolean;
};

/**
 * A stop that asks once.
 *
 * The control is quiet until it is touched: a hover fills it with the
 * destructive role, and the press that ends the work keeps that fill, so the
 * second press cannot be mistaken for the first. A blur, Escape, or the
 * timeout disarms it.
 */
export function StopAction({
  className,
  confirmLabel,
  disabled,
  label,
  onConfirm,
  pending,
}: StopActionProps) {
  const [armed, setArmed] = React.useState(false);

  React.useEffect(() => {
    if (!armed) {
      return;
    }

    const timer = window.setTimeout(() => setArmed(false), ARM_TIMEOUT_MS);

    return () => window.clearTimeout(timer);
  }, [armed]);

  return (
    <Button
      aria-label={armed ? confirmLabel : label}
      className={cn(
        "shrink-0",
        STOP_CLASS,
        armed && "bg-destructive text-primary-foreground",
        className
      )}
      disabled={disabled}
      loading={pending}
      onBlur={() => setArmed(false)}
      onClick={() => {
        if (!armed) {
          setArmed(true);
          return;
        }

        setArmed(false);
        onConfirm();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setArmed(false);
        }
      }}
      size="xs"
      type="button"
      variant="ghost"
    >
      {armed ? confirmLabel : label}
    </Button>
  );
}

/** How long an active unit has been running, ticking in its own leaf. */
export function ElapsedText({
  className,
  startedAt,
}: {
  readonly className?: string;
  readonly startedAt: number;
}) {
  const elapsedMs = useElapsedMs({ running: true, startedAt });

  return (
    <span className={cn("tabular-nums", className)}>
      {formatClock(elapsedMs)}
    </span>
  );
}

/**
 * The time until a timer comes due.
 *
 * The interval follows the distance: seconds when the timer is close, minutes
 * when it is far. A leaf owns the tick so the list around it stays still.
 */
export function DueText({
  className,
  dueAt,
}: {
  readonly className?: string;
  readonly dueAt: number;
}) {
  const { t } = useTranslation();
  const [now, setNow] = React.useState(() => Date.now());
  const remainingMs = dueAt - now;
  const intervalMs =
    remainingMs < 60_000 ? 1000 : remainingMs < 3_600_000 ? 15_000 : 60_000;

  React.useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);

    return () => window.clearInterval(timer);
  }, [dueAt, intervalMs]);

  return (
    <span className={cn("tabular-nums", className)}>
      {remainingMs <= 0
        ? t("backgroundActivity.timer.dueNow")
        : t("backgroundActivity.timer.dueIn", {
            time: formatCountdown(remainingMs),
          })}
    </span>
  );
}

/** The clock time a unit settled at, in the reader's own format. */
export function SettledText({
  at,
  className,
}: {
  readonly at: number;
  readonly className?: string;
}) {
  const { i18n } = useTranslation();
  const lang = isLang(i18n.language) ? i18n.language : DEFAULT_LANG;

  return (
    <span className={cn("tabular-nums", className)}>
      {formatSettledAt(at, lang)}
    </span>
  );
}
