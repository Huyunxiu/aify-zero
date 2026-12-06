import { Message, MessageContent } from "@workspace/ui/blocks/message";
import { AssistantAvatar } from "@workspace/ui/blocks/message-avatar";
import { SESSION_COLUMN } from "@workspace/ui/blocks/session-column";
import { useTheme } from "@workspace/ui/blocks/theme-provider";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@workspace/ui/components/dialog";
import {
  Marker,
  MarkerContent,
  MarkerIcon,
} from "@workspace/ui/components/marker";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { cn } from "@workspace/ui/lib/utils";
import {
  ChevronRightIcon,
  CircleCheckIcon,
  CircleXIcon,
  ClockIcon,
  MoonIcon,
  SunIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { NOTICE_GROUPS } from "./notice-samples";
import type { NoticeSample, NoticeState } from "./notice-samples";
import { useReducedMotion } from "./use-reduced-motion";

type Variant = "compact" | "header" | "separator";

/** The input that opened a dialog. A keyboard open gets no entrance. */
type Input = "pointer" | "keyboard";

const VARIANTS = [
  { key: "compact", labelKey: "noticeDemo.variant.compact", param: "1" },
  { key: "header", labelKey: "noticeDemo.variant.header", param: "2" },
  { key: "separator", labelKey: "noticeDemo.variant.separator", param: "3" },
] as const satisfies readonly {
  key: Variant;
  labelKey: string;
  param: string;
}[];

/** Reads the variant from the address; a missing or unknown value is the first one. */
const readVariant = (): Variant => {
  const value = new URLSearchParams(window.location.search).get("noticeDemo");

  if (value === "2") {
    return "header";
  }

  if (value === "3") {
    return "separator";
  }

  return "compact";
};

const MARKER_VARIANT: Record<Variant, "border" | "default" | "separator"> = {
  compact: "default",
  header: "border",
  separator: "separator",
};

/** The space each variant adds around the shared row. */
const MARKER_SHAPE: Record<Variant, string> = {
  compact: "rounded-md px-2 py-1.5",
  header: "px-2",
  separator: "rounded-md py-1",
};

const STATE_ICON = {
  completed: CircleCheckIcon,
  failed: CircleXIcon,
  fired: ClockIcon,
} as const;

const STATE_COLOR: Record<NoticeState, string> = {
  completed: "text-success",
  failed: "text-destructive",
  fired: "text-muted-foreground",
};

/**
 * The press feedback belongs to the pointer. A key press must not move the row.
 */
const TRIGGER_MOTION =
  "cursor-pointer select-none outline-none transition-[color,background-color,transform] duration-100 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] data-[input=keyboard]:active:scale-100 motion-reduce:transition-none motion-reduce:transform-none";

/** Hover is a fine-pointer affordance. A touch screen gets no hover state. */
const HOVER_TEXT =
  "[@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground";
const HOVER_WASH =
  "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground";
const HOVER_UNDERLINE =
  "[@media(hover:hover)_and_(pointer:fine)]:group-hover/marker:underline";

/** A notice longer than this does not fit one row. */
const DETAIL_TEXT_LENGTH = 160;

/**
 * A keyboard open and a reduced-motion request show the dialog without an
 * entrance. The selector wins over the primitive's own animation classes, and it
 * also covers the backdrop, which sits in the portal.
 */
const INSTANT_STYLE = `
body[data-notice-instant] [data-slot="dialog-overlay"],
body[data-notice-instant] [data-slot="dialog-content"] {
  animation: none;
}
`;

/** One notice in the record, drawn as the selected variant. */
const NoticeMarker = ({
  sample,
  variant,
}: {
  readonly sample: NoticeSample;
  readonly variant: Variant;
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [openedBy, setOpenedBy] = useState<Input>("pointer");
  const label = t(sample.labelKey);
  const state = t(`noticeDemo.state.${sample.state}`);
  const Icon = STATE_ICON[sample.state];
  // A short notice has nothing more to show, so it is not a control. A long
  // notice keeps the dialog.
  const hasDetail =
    sample.output !== undefined || sample.text.length > DETAIL_TEXT_LENGTH;

  const content = (
    <>
      <MarkerIcon className={STATE_COLOR[sample.state]}>
        <Icon />
      </MarkerIcon>
      {variant === "compact" ? (
        <MarkerContent className={cn("min-w-0", hasDetail && "truncate")}>
          <span className="font-medium text-foreground">
            {hasDetail ? sample.summary : sample.text}
          </span>
          <span className="ml-2 text-xs">{state}</span>
        </MarkerContent>
      ) : null}
      {variant === "header" ? (
        <>
          <MarkerContent className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="truncate font-medium text-foreground">
              {sample.command ?? sample.summary}
            </span>
            <span className="shrink-0 text-xs">{state}</span>
          </MarkerContent>
          <span className="shrink-0 text-xs tabular-nums">
            {hasDetail ? (
              <span className={cn("underline-offset-2", HOVER_UNDERLINE)}>
                {t("noticeDemo.viewOutput")}
              </span>
            ) : (
              sample.time
            )}
          </span>
        </>
      ) : null}
      {variant === "separator" ? (
        <MarkerContent>
          <span
            className={cn(
              "font-medium text-foreground underline-offset-2",
              hasDetail && HOVER_UNDERLINE
            )}
          >
            {label}
          </span>
          <span className="ml-1.5 text-xs">
            {sample.command ?? sample.summary}
          </span>
          {sample.state === "failed" ? (
            <span className="ml-1.5 text-xs text-destructive">{state}</span>
          ) : null}
        </MarkerContent>
      ) : null}
      {variant === "compact" && hasDetail ? (
        <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0" />
      ) : null}
    </>
  );

  if (!hasDetail) {
    return (
      <Marker
        aria-label={`${label}: ${sample.summary}, ${state}`}
        className={MARKER_SHAPE[variant]}
        role="note"
        variant={MARKER_VARIANT[variant]}
      >
        {content}
      </Marker>
    );
  }

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <Marker
        className={cn(
          MARKER_SHAPE[variant],
          TRIGGER_MOTION,
          variant === "separator" ? HOVER_TEXT : HOVER_WASH
        )}
        onClick={(event) => {
          // A native button reports a keyboard activation as a click with no count.
          setOpenedBy(event.detail === 0 ? "keyboard" : "pointer");
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.currentTarget.dataset.input = "keyboard";
          }
        }}
        onPointerDown={(event) => {
          event.currentTarget.dataset.input = "pointer";
        }}
        render={<DialogTrigger />}
        variant={MARKER_VARIANT[variant]}
      >
        {content}
      </Marker>
      <NoticeDialog
        label={label}
        open={open}
        openedBy={openedBy}
        sample={sample}
        state={state}
        variant={variant}
      />
    </Dialog>
  );
};

/** The full notice: a plain text block, or a header with its output below it. */
const NoticeDialog = ({
  label,
  open,
  openedBy,
  sample,
  state,
  variant,
}: {
  readonly label: string;
  readonly open: boolean;
  readonly openedBy: Input;
  readonly sample: NoticeSample;
  readonly state: string;
  readonly variant: Variant;
}) => {
  const reducedMotion = useReducedMotion();
  const instant = reducedMotion || openedBy === "keyboard";

  useEffect(() => {
    if (!(open && instant)) {
      return;
    }

    document.body.dataset.noticeInstant = "";

    return () => {
      delete document.body.dataset.noticeInstant;
    };
  }, [instant, open]);

  const header = sample.text.split("\n")[0] ?? sample.text;

  return (
    <DialogContent
      className={cn(
        "flex max-h-[85dvh] flex-col gap-3 overflow-hidden sm:max-w-2xl",
        "origin-center ease-[cubic-bezier(0.16,1,0.3,1)]",
        "data-open:duration-200 data-closed:duration-150",
        "data-open:zoom-in-97 data-closed:zoom-out-97"
      )}
      size="large"
    >
      <DialogHeader className="pr-8">
        <DialogTitle>{label}</DialogTitle>
        <DialogDescription>{`${sample.summary} · ${state}`}</DialogDescription>
      </DialogHeader>
      {variant === "header" && sample.output !== undefined ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <p className="break-words font-mono text-xs text-muted-foreground">
            {header}
          </p>
          <pre className="min-h-0 flex-1 overflow-auto whitespace-pre rounded-lg border border-border bg-muted/50 p-3 font-mono text-xs leading-relaxed text-foreground">
            {sample.output}
          </pre>
        </div>
      ) : (
        <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-3 font-mono text-xs leading-relaxed text-foreground">
          {sample.text}
        </pre>
      )}
    </DialogContent>
  );
};

/** One assistant message that surrounds a notice in the record. */
const AssistantLine = ({ text }: { readonly text: string }) => (
  <Message avatar={<AssistantAvatar bot={null} />} from="assistant">
    <MessageContent>
      <p className="text-sm leading-relaxed">{text}</p>
    </MessageContent>
  </Message>
);

/**
 * The development page for the three completion-notice designs.
 *
 * It draws one record with five notices and the assistant lines around them. The
 * address selects the variant: `?noticeDemo=1`, `2`, or `3`.
 */
export const NoticeDemo = () => {
  const { t } = useTranslation();
  const { resolvedTheme, setTheme } = useTheme();
  const variant = readVariant();
  const isDark = resolvedTheme === "dark";

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <style>{INSTANT_STYLE}</style>
      <header className="sticky top-0 z-10 border-b border-border bg-background">
        <div className="mx-auto flex min-h-14 max-w-4xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2">
          <h1 className="font-medium text-sm">{t("noticeDemo.title")}</h1>
          <div className="flex items-center gap-2">
            <SegmentedControl size="sm">
              {VARIANTS.map((item) => (
                <SegmentedControlItem
                  aria-current={item.key === variant ? "page" : undefined}
                  key={item.key}
                  render={
                    <a href={`?noticeDemo=${item.param}`}>{t(item.labelKey)}</a>
                  }
                />
              ))}
            </SegmentedControl>
            <Button
              aria-label={
                isDark
                  ? t("noticeDemo.useLightTheme")
                  : t("noticeDemo.useDarkTheme")
              }
              onClick={() => {
                setTheme(isDark ? "light" : "dark");
              }}
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              {isDark ? <SunIcon /> : <MoonIcon />}
            </Button>
          </div>
        </div>
      </header>
      <main className={cn(SESSION_COLUMN, "gap-10 py-10")}>
        {NOTICE_GROUPS.map((group) => (
          <section className="flex flex-col gap-5 @container" key={group.id}>
            <AssistantLine text={group.before} />
            <NoticeMarker sample={group.notice} variant={variant} />
            <AssistantLine text={group.after} />
          </section>
        ))}
      </main>
    </div>
  );
};
