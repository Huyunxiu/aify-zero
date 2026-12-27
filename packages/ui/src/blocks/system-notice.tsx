import type { AgentUserPart, StepSource } from "@workspace/agent-client";
import {
  AUTOMATION_STEP_SOURCE,
  DELEGATED_BOT_ROLE_PREFIX,
  isExtensionStepSource,
  isJobNoticeText,
  JOB_NOTICE_OUTPUT_HEADER,
  JOB_NOTICE_STEP_SOURCE,
  readJobNoticeCommand,
  readNoticeStatus,
  readSubagentNoticeInterruptReason,
  readSubagentNoticeReport,
  readSubagentNoticeRole,
  splitLegacyRunGuardParagraph,
  SUBAGENT_NOTICE_STEP_SOURCE,
  TIMER_STEP_SOURCE,
} from "@workspace/agent-client";
import {
  AlertTriangleIcon,
  CircleCheckIcon,
  CircleSlashIcon,
  CircleXIcon,
  ClockIcon,
} from "@workspace/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { CodeBlock, CodeBlockContent } from "../components/code-block";
import { Dialog, DialogContent, DialogTrigger } from "../components/dialog";
import { Marker, MarkerContent, MarkerIcon } from "../components/marker";
import { useInstantDialog } from "../hooks/use-instant-dialog";
import { useReducedMotion } from "../hooks/use-reduced-motion";
import { getUserMessageText } from "../lib/user-parts";
import { cn } from "../lib/utils";
import type { AgentStepStatus } from "./chain-of-turn";
import { StepFrame } from "./steps/shell";

/** The label key of a system notice. Each source adds one entry. */
export type SystemNoticeLabelKey =
  | "automationNotice.marker"
  | "jobNotice.marker"
  | "subagentNotice.marker"
  | "subagentNotice.interrupted"
  | "timerNotice.marker";

/**
 * The label of a message that no person wrote, chosen by its source.
 *
 * A completion notice and a timer firing both take this path: each can be one
 * row of the inbox, and neither belongs in a user bubble.
 * @param source - the source mark on the step.
 * @returns the i18n key, or undefined when the reader wrote the text.
 */
export const systemNoticeLabelKey = (
  source: StepSource | undefined
): SystemNoticeLabelKey | undefined => {
  if (source === JOB_NOTICE_STEP_SOURCE) {
    return "jobNotice.marker";
  }
  if (source === SUBAGENT_NOTICE_STEP_SOURCE) {
    return "subagentNotice.marker";
  }
  if (source === TIMER_STEP_SOURCE) {
    return "timerNotice.marker";
  }
  if (source === AUTOMATION_STEP_SOURCE) {
    return "automationNotice.marker";
  }
  return undefined;
};

/** Resolved display descriptor for a system-originated step source. */
export type SystemNoticeDescriptor =
  | { labelKey: SystemNoticeLabelKey; label?: never }
  | { label: string; labelKey?: never };

/**
 * Resolves notice label metadata for both legacy and structured system step sources.
 * @param source - Source tag on the user-side step.
 * @returns Descriptor for system-originated steps, or `undefined` for human inputs.
 */
export const systemNoticeOf = (
  source: StepSource | undefined
): SystemNoticeDescriptor | undefined => {
  const labelKey = systemNoticeLabelKey(source);
  if (labelKey !== undefined) {
    return { labelKey };
  }
  if (isExtensionStepSource(source) && source.origin === "system") {
    return { label: source.label ?? source.kind };
  }
  return undefined;
};

/**
 * The longest notice that reads as one inline row.
 *
 * A notice with an output section always opens the dialog. The demo measured
 * one row at about 160 characters. A timer follow-up is near 150 characters,
 * and an Automation notice with its rule and next due time is near 200, so this
 * budget separates the two without depending on the age phrase.
 */
export const NOTICE_INLINE_MAX_CHARS = 160;

/** The statuses that report a failure. Only these show a state word. */
const NOTICE_FAILURE_LABEL_KEYS = {
  aborted: "noticeState.aborted",
  error: "noticeState.error",
  failed: "noticeState.failed",
  killed: "noticeState.killed",
  "timed-out": "noticeState.timedOut",
} as const;

const NOTICE_SUCCESS_STATUSES = new Set(["completed", "done"]);

type NoticeFailureStatus = keyof typeof NOTICE_FAILURE_LABEL_KEYS;

type NoticeView = {
  readonly head: string;
  readonly output?: string;
  readonly status?: string;
  readonly text: string;
};

const firstLine = (text: string): string => {
  const end = text.indexOf("\n");
  return end === -1 ? text : text.slice(0, end);
};

const noticeView = (text: string): NoticeView => {
  const head = firstLine(text);
  // The head is the line the producer writes the status on. A report can quote
  // any word, so only the head may decide the status.
  const status = readNoticeStatus(head);

  if (!isJobNoticeText(head)) {
    return { head, status, text };
  }

  const outputAt = text.indexOf(JOB_NOTICE_OUTPUT_HEADER);

  if (outputAt === -1) {
    return { head, status, text };
  }

  return {
    head: text.slice(0, outputAt),
    output: text.slice(outputAt + JOB_NOTICE_OUTPUT_HEADER.length),
    status,
    text,
  };
};

const isFailureStatus = (
  status: string | undefined
): status is NoticeFailureStatus =>
  status !== undefined && status in NOTICE_FAILURE_LABEL_KEYS;

/**
 * The one-line summary a notice shows.
 *
 * A job shows its command, a subagent shows the first line of its report, and a
 * timer shows the sentence it was written as. A short subagent notice keeps the
 * whole report.
 */
const noticeSummary = (
  labelKey: SystemNoticeLabelKey | undefined,
  view: NoticeView,
  wholeReport = false,
  interruptedSummary?: string,
  reportOverride?: string
): string => {
  if (labelKey === "jobNotice.marker") {
    return readJobNoticeCommand(view.head) ?? view.head;
  }

  if (
    labelKey === "subagentNotice.marker" ||
    labelKey === "subagentNotice.interrupted"
  ) {
    if (view.status === "interrupted") {
      const guard = interruptedSummary ?? view.head;
      const report = reportOverride ?? readSubagentNoticeReport(view.text);
      if (report === undefined) {
        return guard;
      }

      return `${guard} ${wholeReport ? report : firstLine(report)}`;
    }

    const report = reportOverride ?? readSubagentNoticeReport(view.text);
    if (report === undefined) {
      return view.head;
    }

    const summary = wholeReport ? report : firstLine(report);
    const role = readSubagentNoticeRole(view.head);

    // A Delegated Bot is named as one: the parent must know which Bot answered.
    return role !== undefined && role.startsWith(DELEGATED_BOT_ROLE_PREFIX)
      ? `${role}: ${summary}`
      : summary;
  }

  return view.text;
};

const NoticeIcon = ({ status }: { readonly status?: string }) => {
  if (status !== undefined && NOTICE_SUCCESS_STATUSES.has(status)) {
    return (
      <MarkerIcon className="text-success">
        <CircleCheckIcon />
      </MarkerIcon>
    );
  }

  if (isFailureStatus(status)) {
    return (
      <MarkerIcon className="text-destructive">
        <CircleXIcon />
      </MarkerIcon>
    );
  }

  if (status === "interrupted") {
    return (
      <MarkerIcon className="text-warning">
        <AlertTriangleIcon />
      </MarkerIcon>
    );
  }

  if (status === "canceled") {
    return (
      <MarkerIcon className="text-muted-foreground">
        <CircleSlashIcon />
      </MarkerIcon>
    );
  }

  return (
    <MarkerIcon className="text-muted-foreground">
      <ClockIcon />
    </MarkerIcon>
  );
};

/**
 * The step state a notice reports, for the frame's own status icon.
 *
 * A notice words its state freely, so only the words the row already treats as
 * one of the six states map. An unknown word draws no icon rather than a green
 * check.
 */
const noticeStepStatus = (
  status: string | undefined
): AgentStepStatus | undefined => {
  if (status === undefined) {
    return undefined;
  }
  if (NOTICE_SUCCESS_STATUSES.has(status)) {
    return "complete";
  }
  if (status === "canceled") {
    return "aborted";
  }
  if (status === "aborted") {
    return "aborted";
  }
  if (status === "interrupted") {
    return "aborted";
  }
  if (isFailureStatus(status)) {
    return "failed";
  }
  return undefined;
};

/** The dialog shows the full text, and a job output scrolls on its own. */
const NoticeDialog = ({
  label,
  description,
  status,
  body,
  wrap,
}: {
  readonly label: string;
  readonly description: string;
  readonly status: AgentStepStatus | undefined;
  readonly body: string;
  readonly wrap: boolean;
}) => (
  <DialogContent
    className={cn(
      "max-h-[85dvh] overflow-hidden bg-transparent p-0 ring-0 shadow-none sm:max-w-2xl"
    )}
    showCloseButton={false}
    size="large"
    surface="child"
  >
    <StepFrame description={description} status={status} title={label}>
      <CodeBlock className="min-h-0">
        <CodeBlockContent
          viewportClassName="max-h-[min(60dvh,32rem)]"
          wrap={wrap}
        >
          {body}
        </CodeBlockContent>
      </CodeBlock>
    </StepFrame>
  </DialogContent>
);

/** The input that opened a notice dialog. A keyboard open gets no entrance. */
type NoticeInput = "pointer" | "keyboard";

/**
 * One system notice: a static note when the text fits one row, or a button that
 * opens the full text when it does not.
 *
 * Every source shares this component. The label key selects the inline summary,
 * and the text carries its own status.
 */
export const SystemNotice = ({
  label: literalLabel,
  labelKey,
  parts,
}: {
  label?: string;
  labelKey?: SystemNoticeLabelKey;
  parts: AgentUserPart[];
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [openedBy, setOpenedBy] = useState<NoticeInput>("pointer");
  const reducedMotion = useReducedMotion();
  useInstantDialog(open, reducedMotion || openedBy === "keyboard");
  const text = getUserMessageText(parts);
  const view = noticeView(text);
  const interrupted =
    labelKey === "subagentNotice.marker" && view.status === "interrupted";
  const resolvedLabelKey: SystemNoticeLabelKey | undefined = interrupted
    ? "subagentNotice.interrupted"
    : labelKey;
  const label = resolvedLabelKey ? t(resolvedLabelKey) : (literalLabel ?? "");
  const rawReport =
    labelKey === "subagentNotice.marker"
      ? readSubagentNoticeReport(view.text)
      : undefined;
  const headInterruptReason = readSubagentNoticeInterruptReason(view.head);
  const legacy =
    interrupted && rawReport !== undefined && headInterruptReason === undefined
      ? splitLegacyRunGuardParagraph(rawReport)
      : undefined;
  const report = legacy === undefined ? rawReport : legacy.report;
  const interruptReason = headInterruptReason ?? legacy?.reason;
  const interruptedSummary = interrupted
    ? t(`runGuard.interrupted.${interruptReason ?? "loop"}`)
    : undefined;
  const body = interrupted
    ? [interruptedSummary, report].filter(Boolean).join("\n\n")
    : (view.output ?? view.text);
  const failure = isFailureStatus(view.status)
    ? t(NOTICE_FAILURE_LABEL_KEYS[view.status])
    : undefined;
  const isLong = interrupted
    ? body.length > NOTICE_INLINE_MAX_CHARS || view.output !== undefined
    : view.output !== undefined || view.text.length > NOTICE_INLINE_MAX_CHARS;

  if (!isLong) {
    const preview = noticeSummary(
      labelKey,
      view,
      true,
      interruptedSummary,
      report
    );

    return (
      <Marker
        aria-label={`${label}: ${preview}`}
        className="py-1"
        role="note"
        variant="separator"
      >
        <NoticeIcon status={view.status} />
        <MarkerContent>
          <span className="font-medium text-foreground">{label}</span>
          <span className="ml-1.5 text-xs">{preview}</span>
          {failure === undefined ? null : (
            <span className="ml-1.5 text-xs text-destructive">{failure}</span>
          )}
        </MarkerContent>
      </Marker>
    );
  }

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <Marker
        aria-label={`${label}: ${noticeSummary(labelKey, view, false, interruptedSummary, report)}`}
        className={cn(
          "cursor-pointer select-none py-1",
          "transition-colors duration-100 ease-[cubic-bezier(0.23,1,0.32,1)]",
          "motion-reduce:transition-none",
          "[@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
        )}
        onClick={(event) => {
          // A native button reports a keyboard activation as a click with no count.
          setOpenedBy(event.detail === 0 ? "keyboard" : "pointer");
        }}
        render={<DialogTrigger />}
        variant="separator"
      >
        <NoticeIcon status={view.status} />
        <MarkerContent className="flex min-w-0 max-w-full flex-1 items-baseline gap-1.5 overflow-hidden">
          <span className="shrink-0 font-medium text-foreground underline-offset-2 [@media(hover:hover)_and_(pointer:fine)]:group-hover/marker:underline">
            {label}
          </span>
          <span className="min-w-0 truncate text-xs">
            {noticeSummary(labelKey, view, false, interruptedSummary, report)}
          </span>
          {failure === undefined ? null : (
            <span className="shrink-0 text-xs text-destructive">{failure}</span>
          )}
        </MarkerContent>
      </Marker>
      <NoticeDialog
        body={body}
        description={
          view.output === undefined
            ? noticeSummary(labelKey, view, false, interruptedSummary, report)
            : view.head
        }
        label={label}
        status={noticeStepStatus(view.status)}
        wrap={interrupted || view.output === undefined}
      />
    </Dialog>
  );
};
