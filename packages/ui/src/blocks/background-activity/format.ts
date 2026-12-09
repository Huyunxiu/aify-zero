/**
 * How a background activity is written down: a clock, a countdown, a byte
 * count, and the words for a job status or a timer kind.
 *
 * These functions hold no state and read no theme. A component decides where
 * the number goes and which role its colour comes from.
 */
import type { JobStatus } from "@workspace/agent-client";

/** A clock reading: `0:42`, `12:05`, `1:02:09`. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** A countdown as one unit: `12s`, `4m`, `1h 05m`, `2d 4h`. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor(total / 3600) % 24;
  const minutes = Math.floor(total / 60) % 60;

  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  if (minutes > 0) {
    return `${minutes}m`;
  }

  return `${total}s`;
}

/** A byte count: `0 B`, `812 B`, `12.4 KB`, `3.1 MB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = units[0]!;

  for (const next of units.slice(1)) {
    if (value < 1024) {
      break;
    }

    value /= 1024;
    unit = next;
  }

  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

/** The word for one `Job` status. */
export const JOB_STATUS_LABEL_KEYS = {
  completed: "backgroundActivity.jobStatus.completed",
  failed: "backgroundActivity.jobStatus.failed",
  killed: "backgroundActivity.jobStatus.killed",
  running: "backgroundActivity.jobStatus.running",
  stopping: "backgroundActivity.jobStatus.stopping",
} as const satisfies Record<JobStatus, string>;

/**
 * The word for a pending timer.
 *
 * Every pending timer is one follow-up: recurring work is an Automation, and it
 * has its own row. So the label does not vary, and there is no second word.
 */
export const TIMER_KIND_LABEL_KEY = "backgroundActivity.timerKind.followUp";

/**
 * The time a unit settled, in the reader's clock: `14:32`.
 *
 * A finished activity is history. A date would be noise on the same day, and
 * "2 minutes ago" would keep changing after the fact.
 */
export function formatSettledAt(at: number, lang: string): string {
  return new Intl.DateTimeFormat(lang, {
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
}
