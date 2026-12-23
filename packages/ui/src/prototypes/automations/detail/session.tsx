import {
  APPROVAL_CARD_SURFACE,
  ApprovalCard,
} from "@workspace/ui/blocks/approval-card";
import { Bubble, BubbleContent } from "@workspace/ui/components/bubble";
import { Button } from "@workspace/ui/components/button";
import { Textarea } from "@workspace/ui/components/textarea";
import {
  ArrowLeftIcon,
  CalendarClockIcon,
  CircleAlertIcon,
  CircleSlashIcon,
  LoaderCircleIcon,
  SendIcon,
  SquareTerminalIcon,
} from "@workspace/ui/icons";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { formatRunTime, useDetailCopy } from "./copy";
import type { AutomationDetail, Run, RunBlock, RunStep } from "./data";
import { StatusBadge } from "./pieces";

/** Draws `code` spans inside one line of session text. */
function InlineText({ text }: { readonly text: string }) {
  const parts = text.split(/(`[^`]+`)/gu);

  return (
    <>
      {parts.map((part, index) =>
        part.length > 2 && part.startsWith("`") && part.endsWith("`") ? (
          <code
            className="rounded-sm bg-muted px-1 py-0.5 font-mono text-xs"
            key={`${index}-${part}`}
          >
            {part.slice(1, -1)}
          </code>
        ) : (
          <React.Fragment key={`${index}-${part}`}>{part}</React.Fragment>
        )
      )}
    </>
  );
}

function StepRow({ step }: { readonly step: RunStep }) {
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-1.5 font-mono text-xs">
      <SquareTerminalIcon
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground"
      />
      <span className="shrink-0 text-foreground">{step.tool}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {step.input}
      </span>
      <span className="shrink-0 text-muted-foreground tabular-nums">
        {step.duration}
      </span>
    </div>
  );
}

function BlockView({
  block,
  onRespond,
}: {
  readonly block: RunBlock;
  readonly onRespond: (approved: boolean, reason?: string) => void;
}) {
  const { t } = useTranslation();

  switch (block.kind) {
    case "prompt":
    case "user": {
      return (
        <div className="flex justify-end">
          <Bubble align="end" variant="secondary">
            <BubbleContent>{block.text}</BubbleContent>
          </Bubble>
        </div>
      );
    }
    case "steps": {
      return (
        <div className="flex flex-col gap-1.5">
          {block.steps.map((step) => (
            <StepRow key={`${step.tool}-${step.input}`} step={step} />
          ))}
        </div>
      );
    }
    case "text":
    case "reply": {
      return (
        <p className="whitespace-pre-wrap text-sm leading-relaxed">
          <InlineText text={block.text} />
        </p>
      );
    }
    case "code": {
      return (
        <pre className="overflow-x-auto rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs leading-relaxed">
          {block.text}
        </pre>
      );
    }
    case "skipped": {
      return (
        <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-muted-foreground text-sm">
          <CircleSlashIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <p className="leading-relaxed">{block.text}</p>
        </div>
      );
    }
    case "error": {
      return (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-destructive text-sm">
          <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <p className="leading-relaxed">{block.text}</p>
        </div>
      );
    }
    case "approval": {
      return (
        <div className={APPROVAL_CARD_SURFACE}>
          <ApprovalCard
            approved={
              block.state === "pending" ? undefined : block.state === "approved"
            }
            onRespond={(approved, answer) => {
              onRespond(approved, answer?.reason);
            }}
            payload={{
              note:
                block.cwd === undefined
                  ? undefined
                  : t("approvalCard.runsIn", { cwd: block.cwd }),
              text: block.input,
            }}
            reason={block.reason}
            toolName={block.toolName}
          />
        </div>
      );
    }
    default: {
      return null;
    }
  }
}

function ReplyComposer({
  onSend,
}: {
  readonly onSend: (text: string) => void;
}) {
  const copy = useDetailCopy();
  const [text, setText] = React.useState("");

  const submit = (): void => {
    const value = text.trim();

    if (value.length === 0) {
      return;
    }

    onSend(value);
    setText("");
  };

  return (
    <form
      className="shrink-0 border-t border-border px-4 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="mx-auto flex w-full max-w-2xl items-end gap-2">
        <Textarea
          aria-label={copy.replyPlaceholder}
          className="max-h-32 min-h-9 flex-1 resize-none py-2 text-sm"
          onChange={(event) => {
            setText(event.target.value);
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              submit();
            }
          }}
          placeholder={copy.replyPlaceholder}
          rows={1}
          value={text}
        />
        <Button
          aria-label={copy.send}
          disabled={text.trim().length === 0}
          size="icon"
          type="submit"
        >
          <SendIcon />
        </Button>
      </div>
    </form>
  );
}

/**
 * One run as a session. The same body serves a full pane, a split pane,
 * and the narrow drill view; only the back button changes.
 */
export function RunSession({
  automation,
  now,
  onBack,
  onRespond,
  onSend,
  run,
}: {
  readonly automation: AutomationDetail;
  readonly now: number;
  readonly onBack?: () => void;
  readonly onRespond: (approved: boolean, reason?: string) => void;
  readonly onSend: (text: string) => void;
  readonly run: Run;
}) {
  const { i18n } = useTranslation();
  const copy = useDetailCopy();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {onBack === undefined ? null : (
          <Button
            aria-label={copy.backToRuns}
            className="shrink-0"
            onClick={onBack}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <ArrowLeftIcon />
          </Button>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-sm">{run.title}</p>
          <p className="truncate text-muted-foreground text-xs">
            {formatRunTime(run.at, now, i18n.language)} · {automation.name}
          </p>
        </div>
        <StatusBadge status={run.status} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-5 py-5">
          <div className="flex items-center gap-2 text-muted-foreground text-xs">
            <CalendarClockIcon aria-hidden className="size-3.5" />
            <span>{copy.automationFired}</span>
            <span aria-hidden>·</span>
            <span className="tabular-nums">
              {formatRunTime(run.at, now, i18n.language)}
            </span>
          </div>

          {run.blocks.map((block, index) => (
            <BlockView
              block={block}
              key={`${run.id}-${index}`}
              onRespond={onRespond}
            />
          ))}

          {run.status === "running" ? (
            <div className="flex items-center gap-2 text-muted-foreground text-xs">
              <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
              {copy.running}…
            </div>
          ) : null}
        </div>
      </div>

      <ReplyComposer onSend={onSend} />
    </div>
  );
}

/** The quiet pane a split shows before a run is chosen. */
export function EmptySessionPane({
  hint,
  title,
}: {
  readonly hint: string;
  readonly title: string;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1.5 px-6 text-center">
      <span className="grid size-9 place-items-center rounded-lg bg-muted text-muted-foreground">
        <CalendarClockIcon className="size-4" />
      </span>
      <p className="font-medium text-sm">{title}</p>
      <p className="max-w-60 text-muted-foreground text-xs">{hint}</p>
    </div>
  );
}
