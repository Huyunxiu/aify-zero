import type { SessionStatus as SessionStatusValue } from "@workspace/agent-client";
import { cn } from "@workspace/ui/lib/utils";
import type { ComponentProps, ReactNode } from "react";
import { useTranslation } from "react-i18next";

const DISC_RADIUS = 10;

/** The shape of "a turn waits for the reader": a bold ring and a core. */
const RING_RADIUS = 8.4;
const RING_STROKE = 2.8;
const CORE_RADIUS = 3.6;

const RUNNING = <path d="M21 12a9 9 0 1 1-6.219-8.56" strokeWidth="2" />;

const WAIT_REVIEW = (
  <>
    <circle
      cx="12"
      cy="12"
      r={RING_RADIUS}
      fill="none"
      strokeWidth={RING_STROKE}
    />
    <circle cx="12" cy="12" r={CORE_RADIUS} stroke="none" />
  </>
);

const INTERRUPTED = (
  <>
    <circle
      cx="12"
      cy="12"
      r={RING_RADIUS}
      fill="none"
      strokeWidth={RING_STROKE}
    />
    <line x1="10" x2="10" y1="8.5" y2="15.5" strokeWidth="2.2" />
    <line x1="14" x2="14" y1="8.5" y2="15.5" strokeWidth="2.2" />
  </>
);

const DONE = (
  <>
    <circle cx="12" cy="12" r={DISC_RADIUS} strokeWidth="0" />
    <path d="m16 9-5.5 5.5L8 12" fill="none" strokeWidth="2" />
  </>
);

const CANCELED = (
  <>
    <circle cx="12" cy="12" r={DISC_RADIUS} strokeWidth="0" />
    <line x1="9" x2="15" y1="15" y2="9" strokeWidth="2" />
  </>
);

/** A clock face: no one stopped this run, the limit did. */
const TIMED_OUT = (
  <>
    <circle cx="12" cy="12" r={DISC_RADIUS} strokeWidth="0" />
    <circle
      cx="12"
      cy="12"
      r={RING_RADIUS}
      fill="none"
      strokeWidth={RING_STROKE}
    />
    <path d="M12 7.6v4.9l3.2 1.9" fill="none" strokeWidth="1.8" />
  </>
);

const ERROR = (
  <>
    <circle cx="12" cy="12" r={DISC_RADIUS} strokeWidth="0" />
    <path d="m15 9-6 6" fill="none" strokeWidth="2" />
    <path d="m9 9 6 6" fill="none" strokeWidth="2" />
  </>
);

/**
 * Colour goes through `fill-*` and `stroke-*`, never `text-*`.
 *
 * A sidebar row paints `text-sidebar-accent-foreground` on every direct `svg`
 * child, and that rule outranks a class on the icon itself. A `text-*` colour
 * added here would be lost without an error — which is how `wait_review` used
 * to render without its amber.
 *
 * The ink is a role. `done` and `error` use the `*-foreground` of their fill,
 * which reads on that fill in every theme. `canceled` and `timed-out` draw a
 * quiet disc, and the contract gives that disc no `*-foreground`; its mark
 * takes the page colour, which inverts with the mode.
 */
const STATUS_STYLES: Record<SessionStatusValue, string> = {
  idle: "",
  // Spun, not merely tinted: in a list where nothing else moves, the motion is
  // what makes a running turn findable without reading it.
  running: "animate-spin stroke-muted-foreground motion-reduce:animate-none",
  wait_review: "stroke-warning fill-warning",
  interrupted: "stroke-warning fill-warning",
  done: "fill-primary stroke-primary-foreground",
  canceled: "fill-muted-foreground stroke-background",
  "timed-out": "fill-muted-foreground stroke-background",
  error: "fill-destructive stroke-destructive-foreground",
};

const STATUS_MARKS: Record<SessionStatusValue, ReactNode> = {
  idle: null,
  running: RUNNING,
  wait_review: WAIT_REVIEW,
  interrupted: INTERRUPTED,
  done: DONE,
  canceled: CANCELED,
  "timed-out": TIMED_OUT,
  error: ERROR,
};

/** The word for each state. The mark names itself with the same key. */
export const STATUS_LABEL_KEYS = {
  idle: "sessions.status.idle",
  running: "sessions.status.running",
  wait_review: "sessions.status.waitReview",
  interrupted: "sessions.status.interrupted",
  done: "sessions.status.done",
  canceled: "sessions.status.canceled",
  "timed-out": "sessions.status.timedOut",
  error: "sessions.status.error",
} as const satisfies Record<SessionStatusValue, string>;

export type SessionStatusProps = Omit<ComponentProps<"svg">, "children"> & {
  status: SessionStatusValue;
};

/**
 * The status of one session: a filled disc with a mark on it.
 *
 * The mark is the ink of its own fill, so it needs no knowledge of what the row
 * paints behind it. `idle` draws nothing — a session that has not started has
 * nothing to report, and the empty box keeps the titles in one column.
 *
 * The disc keeps its own strokes. It is a badge, not a line icon: its disc is
 * a filled shape, and the mark must stay readable at the smallest row. The
 * icon stroke of the theme therefore does not apply.
 */
export function SessionStatus({
  status,
  className,
  ...props
}: SessionStatusProps) {
  const { t } = useTranslation();

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label={t(STATUS_LABEL_KEYS[status])}
      role="img"
      className={cn("size-3.5 shrink-0", STATUS_STYLES[status], className)}
      {...props}
    >
      {STATUS_MARKS[status]}
    </svg>
  );
}
