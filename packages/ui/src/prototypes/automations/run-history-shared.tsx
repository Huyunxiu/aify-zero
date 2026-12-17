import {
  STATUS_LABEL_KEYS,
  SessionStatus,
} from "@workspace/ui/blocks/session-status";
import { Button } from "@workspace/ui/components/button";
import { Spinner } from "@workspace/ui/components/spinner";
import type { TFunction } from "i18next";
import { AlertTriangleIcon, CheckIcon, PencilIcon, XIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { PrototypeAutomation } from "./prototype-data";
import type { PrototypeRun, PrototypeRunStepState } from "./prototype-runs";
import { usePrototypeCopy } from "./prototype-shared";

export const formatRelativeTime = (
  at: number,
  now: number,
  language: string
): string => {
  // The prototype keeps a page-start `now`; a run that starts later must not
  // read as a future time.
  const diff = Math.min(0, at - now);
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat(language, { numeric: "auto" });

  if (abs < 60_000) {
    return rtf.format(0, "second");
  }

  if (abs < 3_600_000) {
    return rtf.format(Math.round(diff / 60_000), "minute");
  }

  if (abs < 86_400_000) {
    return rtf.format(Math.round(diff / 3_600_000), "hour");
  }

  return rtf.format(Math.round(diff / 86_400_000), "day");
};

export const formatAbsoluteTime = (at: number, language: string): string =>
  new Intl.DateTimeFormat(language, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(at));

export const formatRunDuration = (durationMs: number | null): string => {
  if (durationMs === null) {
    return "—";
  }

  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  if (minutes === 0) {
    return `${seconds}s`;
  }

  return `${minutes}m ${seconds}s`;
};

const sameDay = (left: Date, right: Date): boolean =>
  left.getFullYear() === right.getFullYear() &&
  left.getMonth() === right.getMonth() &&
  left.getDate() === right.getDate();

export const runDayLabel = (
  at: number,
  now: number,
  language: string,
  copy: ReturnType<typeof usePrototypeCopy>
): string => {
  const day = new Date(at);
  const today = new Date(now);

  if (sameDay(day, today)) {
    return copy.today;
  }

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);

  if (sameDay(day, yesterday)) {
    return copy.yesterday;
  }

  return new Intl.DateTimeFormat(language, {
    day: "numeric",
    month: "short",
    weekday: "short",
  }).format(day);
};

export const statusLabel = (
  status: PrototypeRun["status"],
  t: TFunction
): string => t(STATUS_LABEL_KEYS[status]);

function StepMark({ state }: { readonly state: PrototypeRunStepState }) {
  if (state === "running") {
    return <Spinner aria-hidden className="mt-0.5 size-3.5 shrink-0" />;
  }

  if (state === "error") {
    return (
      <XIcon
        aria-hidden
        className="mt-0.5 size-3.5 shrink-0 text-destructive"
      />
    );
  }

  if (state === "wait_review") {
    return (
      <AlertTriangleIcon
        aria-hidden
        className="mt-0.5 size-3.5 shrink-0 text-warning"
      />
    );
  }

  return (
    <CheckIcon
      aria-hidden
      className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
    />
  );
}

/**
 * One run as a reader sees it.
 *
 * The reader stays simple on purpose: the run is one object, its steps are
 * what happened, and its output is the text to read. A run that waits for a
 * decision puts that decision at the top, where it cannot be missed.
 */
export function RunDetail({
  automation,
  onApprove,
  onClose,
  onEdit,
  run,
  showAutomation = false,
}: {
  readonly automation: PrototypeAutomation;
  readonly onApprove?: (runId: string) => void;
  readonly onClose?: () => void;
  readonly onEdit?: () => void;
  readonly run: PrototypeRun;
  readonly showAutomation?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const copy = usePrototypeCopy();
  const waiting = run.status === "wait_review" && run.approval !== undefined;
  const meta = [
    formatAbsoluteTime(run.startedAt, i18n.language),
    run.trigger === "manual" ? copy.manual : copy.scheduled,
    run.durationMs === null
      ? null
      : `${copy.duration} ${formatRunDuration(run.durationMs)}`,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="shrink-0 border-border border-b px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {showAutomation ? (
              <div className="truncate font-medium text-sm">
                {automation.name}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5">
                <SessionStatus status={run.status} />
                <span className="font-medium text-sm">
                  {statusLabel(run.status, t)}
                </span>
              </span>
              {run.merged ? (
                <span className="rounded-full bg-muted px-2 py-0.5 text-muted-foreground text-xs">
                  {copy.sharedSession}
                </span>
              ) : null}
            </div>
            <div className="mt-1 text-muted-foreground text-xs tabular-nums">
              {meta}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {onEdit === undefined ? null : (
              <Button onClick={onEdit} size="xs" type="button" variant="ghost">
                <PencilIcon />
                {t("automations.edit")}
              </Button>
            )}
            {onClose === undefined ? null : (
              <Button
                aria-label={t("automations.cancel")}
                onClick={onClose}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <XIcon />
              </Button>
            )}
          </div>
        </div>
      </header>

      <div className="scroll-fade min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="flex flex-col gap-4">
          {waiting ? (
            <div className="rounded-lg border border-warning/30 bg-warning/10 p-3">
              <div className="flex items-start gap-2">
                <AlertTriangleIcon
                  aria-hidden
                  className="mt-0.5 size-4 shrink-0 text-warning"
                />
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-sm">{run.approval?.title}</p>
                  <p className="mt-1 text-muted-foreground text-xs leading-5">
                    {run.approval?.body}
                  </p>
                </div>
              </div>
              {onApprove === undefined ? null : (
                <div className="mt-3">
                  <Button
                    onClick={() => onApprove(run.id)}
                    size="sm"
                    type="button"
                  >
                    {copy.approve}
                  </Button>
                </div>
              )}
            </div>
          ) : null}

          <p className="text-muted-foreground text-xs">
            {run.merged ? copy.sharedSessionNote : copy.isolatedSessionNote}
          </p>

          <p className="break-words text-sm leading-6">{run.summary}</p>

          <section>
            <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
              {copy.task}
            </h3>
            <p className="mt-1.5 break-words text-sm leading-6">
              {automation.prompt}
            </p>
          </section>

          <section>
            <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
              {copy.whatItDid}
            </h3>
            <ol className="mt-2 flex flex-col gap-2">
              {run.steps.map((step) => (
                <li className="flex items-start gap-2" key={step.label}>
                  <StepMark state={step.state} />
                  <div className="min-w-0">
                    <p className="break-words text-sm">{step.label}</p>
                    {step.detail === undefined ? null : (
                      <p className="text-muted-foreground text-xs">
                        {step.detail}
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </section>

          {run.output === undefined ? null : (
            <section>
              <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                {run.output.label}
              </h3>
              <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/40 p-3 font-mono text-xs leading-5">
                {run.output.text}
              </pre>
            </section>
          )}

          {run.status === "running" ? (
            <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-muted-foreground text-xs">
              {copy.stillRunning}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
