import { renderToReactElement } from "@tiptap/static-renderer";
import type {
  AgentUserPart,
  AgentUserTurn,
  StepSource,
} from "@workspace/agent-client";
import {
  isAgentFilePart,
  isAgentTextPart,
  isJobNoticeText,
  JOB_NOTICE_OUTPUT_HEADER,
  JOB_NOTICE_STEP_SOURCE,
  readJobNoticeCommand,
  readNoticeStatus,
  readSubagentNoticeReport,
  SUBAGENT_NOTICE_STEP_SOURCE,
  TIMER_STEP_SOURCE,
} from "@workspace/agent-client";
import {
  CircleCheckIcon,
  CircleSlashIcon,
  CircleXIcon,
  ClockIcon,
} from "lucide-react";
import { nanoid } from "nanoid";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Attachment,
  AttachmentPreview,
  AttachmentRemove,
  Attachments,
} from "../blocks/attachments";
import { CopyButton } from "../components/copy-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../components/dialog";
import { Marker, MarkerContent, MarkerIcon } from "../components/marker";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../components/tooltip";
import { useInstantDialog } from "../hooks/use-instant-dialog";
import { useReducedMotion } from "../hooks/use-reduced-motion";
import { useTouchPrimary } from "../hooks/use-touch-primary";
import { cn } from "../lib/utils";
import { Message, MessageActions, MessageContent } from "./message";
import { UserAvatar } from "./message-avatar";
import { PROMPT_TEXT_EXTENSIONS } from "./prompt-mention";
import { textToJSONContent } from "./prompt-tag";

/** 用户侧 parts 的纯文本；复制按钮和渲染都用同一份。 */
export const getUserMessageText = (parts: AgentUserPart[]): string =>
  parts
    .filter(isAgentTextPart)
    .map((part) => part.text)
    .join("\n\n");

/**
 * 用户消息的附件。
 *
 * 顶层用户消息和 assistant turn 里的 steering step 共用它；`onRemove` 不传，
 * 历史消息里的附件因此不显示删除按钮。
 */
export const UserMessageAttachments = ({
  parts,
}: {
  parts: AgentUserPart[];
}) => {
  const files = parts.filter(isAgentFilePart).map((file) => ({
    filename: file.filename,
    id: nanoid(),
    mediaType: file.mediaType,
    type: file.type,
    url: file.url,
  }));

  if (files.length === 0) {
    return null;
  }

  return (
    <Attachments
      className="flex items-start flex-wrap gap-2 ml-auto w-fit"
      variant="grid"
    >
      {files.map((file, i) => (
        <Attachment
          data={file}
          key={`${file.type}-${file.mediaType}-${file.filename}-${i}`}
        >
          <AttachmentPreview />
          <AttachmentRemove />
        </Attachment>
      ))}
    </Attachments>
  );
};

/** Draws a question's text, with its tags rebuilt as mentions. */
const renderPromptText = (text: string) =>
  renderToReactElement({
    content: textToJSONContent(text),
    extensions: PROMPT_TEXT_EXTENSIONS,
  });

/** 用户消息的正文；空文本不渲染外壳。 */
export const UserMessageText = ({ parts }: { parts: AgentUserPart[] }) => {
  const text = getUserMessageText(parts);

  if (text.length === 0) {
    return null;
  }

  return (
    <div className="size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
      {renderPromptText(text)}
    </div>
  );
};

/** 系统消息的标题键；每加一种来源，这里多一项。 */
export type SystemNoticeLabelKey =
  | "jobNotice.marker"
  | "subagentNotice.marker"
  | "timerNotice.marker";

/**
 * 一条不是用户说的消息，按来源取标题。
 *
 * 完成通知和定时器到点都走这条：它们都可能是收件箱里的一行，也都不该画成
 * 用户气泡。
 * @param source - step 上的来源标记。
 * @returns i18n 键；用户自己说的话返回 undefined。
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
  return undefined;
};

/**
 * The longest notice that reads as one inline row.
 *
 * A notice with an output section always opens the dialog. The demo measured
 * one row at about 160 characters. A timer follow-up is near 150 characters,
 * and a schedule notice with its time zone and next due time is near 200, so
 * this budget separates the two without depending on the age phrase.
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

/** The statuses that report success. */
const NOTICE_SUCCESS_STATUSES = new Set(["completed", "done"]);

type NoticeFailureStatus = keyof typeof NOTICE_FAILURE_LABEL_KEYS;

/** One notice, split into the row summary and the output the dialog scrolls. */
type NoticeView = {
  readonly head: string;
  readonly output?: string;
  readonly status?: string;
  readonly text: string;
};

/** Splits one notice into its head, its output, and the full text. */
const noticeView = (text: string): NoticeView => {
  const head = text.split("\n")[0] ?? text;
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

/** Tells whether a status reports a failure. */
const isFailureStatus = (
  status: string | undefined
): status is NoticeFailureStatus =>
  status !== undefined && status in NOTICE_FAILURE_LABEL_KEYS;

/** The first line of a report. */
const firstLine = (text: string): string => text.split("\n")[0] ?? text;

/**
 * The one-line summary a notice shows.
 *
 * A job shows its command, a subagent shows the first line of its report, and a
 * timer shows the sentence it was written as.
 */
const noticeSummary = (
  labelKey: SystemNoticeLabelKey,
  view: NoticeView
): string => {
  if (labelKey === "jobNotice.marker") {
    return readJobNoticeCommand(view.head) ?? view.head;
  }

  if (labelKey === "subagentNotice.marker") {
    const report = readSubagentNoticeReport(view.text);
    return report === undefined ? view.head : firstLine(report);
  }

  return view.text;
};

/**
 * The inline content of a short notice.
 *
 * A job shows its command, and a subagent shows its report. A timer already
 * writes a human sentence, so it keeps its full text.
 */
const noticePreview = (
  labelKey: SystemNoticeLabelKey,
  view: NoticeView
): string => {
  if (labelKey === "jobNotice.marker") {
    return noticeSummary(labelKey, view);
  }

  if (labelKey === "subagentNotice.marker") {
    return readSubagentNoticeReport(view.text) ?? noticeSummary(labelKey, view);
  }

  return view.text;
};

/** The icon and the tone that a status earns. */
export const NoticeIcon = ({ status }: { readonly status?: string }) => {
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

/** The dialog shows the full text, and a job output scrolls on its own. */
const NoticeDialog = ({
  label,
  labelKey,
  view,
}: {
  readonly label: string;
  readonly labelKey: SystemNoticeLabelKey;
  readonly view: NoticeView;
}) => (
  <DialogContent
    className={cn(
      "flex max-h-[85dvh] flex-col gap-3 overflow-hidden sm:max-w-2xl"
    )}
    size="large"
  >
    <DialogHeader className="pr-8">
      <DialogTitle>{label}</DialogTitle>
      <DialogDescription className="break-words font-mono text-xs">
        {view.output === undefined ? noticeSummary(labelKey, view) : view.head}
      </DialogDescription>
    </DialogHeader>
    {view.output === undefined ? (
      <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-3 font-mono text-xs leading-relaxed text-foreground">
        {view.text}
      </pre>
    ) : (
      <pre className="min-h-0 flex-1 overflow-auto whitespace-pre rounded-lg border border-border bg-muted/50 p-3 font-mono text-xs leading-relaxed text-foreground">
        {view.output}
      </pre>
    )}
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
  labelKey,
  parts,
}: {
  labelKey: SystemNoticeLabelKey;
  parts: AgentUserPart[];
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [openedBy, setOpenedBy] = useState<NoticeInput>("pointer");
  const reducedMotion = useReducedMotion();
  useInstantDialog(open, reducedMotion || openedBy === "keyboard");
  const text = getUserMessageText(parts);
  const view = noticeView(text);
  const label = t(labelKey);
  const failure = isFailureStatus(view.status)
    ? t(NOTICE_FAILURE_LABEL_KEYS[view.status])
    : undefined;
  const isLong =
    view.output !== undefined || view.text.length > NOTICE_INLINE_MAX_CHARS;

  if (!isLong) {
    const preview = noticePreview(labelKey, view);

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
        aria-label={`${label}: ${noticeSummary(labelKey, view)}`}
        className={cn(
          "cursor-pointer select-none py-1 outline-none",
          "transition-colors duration-100 ease-[cubic-bezier(0.23,1,0.32,1)]",
          "focus-visible:ring-3 focus-visible:ring-ring/50",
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
            {noticeSummary(labelKey, view)}
          </span>
          {failure === undefined ? null : (
            <span className="shrink-0 text-xs text-destructive">{failure}</span>
          )}
        </MarkerContent>
      </Marker>
      <NoticeDialog label={label} labelKey={labelKey} view={view} />
    </Dialog>
  );
};

type UserMessageProps = {
  turn: AgentUserTurn;
  onFork?: (turnId: string) => void;
};

export const UserMessage = ({ turn }: UserMessageProps) => {
  const isTouch = useTouchPrimary();
  // A user turn wraps exactly one user step, so flattening gives back the flat
  // part list the rendering below was written against.
  const parts: AgentUserPart[] = turn.content.flatMap((step) => step.content);
  const text = getUserMessageText(parts);
  const noticeKey = turn.content
    .map((step) => systemNoticeLabelKey(step.source))
    .find((key) => key !== undefined);

  // 完成通知和定时器到点都不是用户说的话：不画用户气泡，也不给复制与重新生成
  // 的动作。
  if (noticeKey !== undefined) {
    return <SystemNotice labelKey={noticeKey} parts={parts} />;
  }

  return (
    <Message avatar={<UserAvatar />} from="user" className="group">
      <UserMessageAttachments parts={parts} />
      <MessageContent>
        <UserMessageText parts={parts} />
      </MessageContent>
      {text.length > 0 && (
        <MessageActions
          className={cn(
            !isTouch && [
              "opacity-0 pointer-events-none transition-opacity duration-150",
              "group-hover:opacity-100 group-hover:pointer-events-auto",
              "group-focus-within:opacity-100 group-focus-within:pointer-events-auto",
            ]
          )}
        >
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger render={<div />}>
                <CopyButton
                  className="text-muted-foreground"
                  size="icon-sm"
                  variant="ghost"
                  label="Copy"
                  message={text}
                />
              </TooltipTrigger>
              <TooltipContent>
                <p>Copy to clipboard</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </MessageActions>
      )}
    </Message>
  );
};
