/**
 * The background activities of one session as one value.
 *
 * A snapshot is the answer of the aggregate read. An `activity` event is one
 * upsert or removal on the `Session Event Stream`. This module owns the rule
 * that folds the second into the first, and the order the screen shows, so the
 * client, the panels, and the tests share one answer.
 */
import type {
  BackgroundActivityEvent,
  BackgroundJobItem,
  BackgroundSubagentItem,
  BackgroundTimerItem,
  JobStatus,
  SessionBackgroundActivities,
  SessionStatus,
} from "@workspace/agent-client";

/** One unit of background work, tagged with the kind it came from. */
export type BackgroundActivityEntry =
  | BackgroundSubagentEntry
  | BackgroundJobEntry
  | BackgroundTimerEntry;

export type BackgroundSubagentEntry = {
  readonly kind: "subagent";
  readonly item: BackgroundSubagentItem;
};

export type BackgroundJobEntry = {
  readonly kind: "job";
  readonly item: BackgroundJobItem;
};

export type BackgroundTimerEntry = {
  readonly kind: "timer";
  readonly item: BackgroundTimerItem;
};

/** What the screen counts: the active units of each kind, and their sum. */
export type BackgroundActivityCounts = {
  readonly jobs: number;
  readonly subagents: number;
  readonly timers: number;
  readonly active: number;
};

/**
 * The snapshot split by kind, in the order the view draws the sections.
 *
 * A reader asks "what are my subagents doing", then "what do my jobs do", and
 * only then "what wakes me later". Status is a property of a row, not a way to
 * split the list: a settled unit stays under its kind.
 */
export type BackgroundActivityKindGroups = {
  readonly subagents: readonly BackgroundSubagentEntry[];
  readonly jobs: readonly BackgroundJobEntry[];
  readonly timers: readonly BackgroundTimerEntry[];
};

/** A snapshot with no unit. */
export function emptyBackgroundActivities(): SessionBackgroundActivities {
  return { subagents: [], jobs: [], timers: [] };
}

/**
 * A `Subagent` is active while its run does not hold a terminal status.
 *
 * `wait_review` is active: the child is held on an answer, not finished. This
 * is the same rule the server applies when it lists the children of a session.
 */
export function isActiveSubagentStatus(status: SessionStatus): boolean {
  return status === "running" || status === "wait_review";
}

/** A `Job` is active until it settles or its cancellation is requested. */
export function isActiveJobStatus(status: JobStatus): boolean {
  return status === "running" || status === "stopping";
}

/** The key that names one entry across the three kinds. */
export function backgroundActivityKey(entry: BackgroundActivityEntry): string {
  switch (entry.kind) {
    case "subagent": {
      return `subagent:${entry.item.sessionId}`;
    }
    case "job": {
      return `job:${entry.item.id}`;
    }
    case "timer": {
      return `timer:${entry.item.id}`;
    }
    default: {
      // Every kind is listed above. A kind from a newer server has no key.
      return "";
    }
  }
}

/** Replace one item in place, or append it when the list does not hold it. */
function upsertBy<T>(
  items: readonly T[],
  item: T,
  keyOf: (entry: T) => string
): T[] {
  const key = keyOf(item);
  const index = items.findIndex((entry) => keyOf(entry) === key);

  if (index === -1) {
    return [...items, item];
  }

  const next = [...items];
  next[index] = item;
  return next;
}

/**
 * Fold one live event into a snapshot.
 *
 * An upsert replaces the unit with the same id, so a status change does not
 * duplicate a row. A removal drops the unit; the panel does not keep a
 * tombstone because the aggregate read would not return one either.
 */
export function applyBackgroundActivityEvent(
  snapshot: SessionBackgroundActivities,
  event: BackgroundActivityEvent
): SessionBackgroundActivities {
  switch (event.kind) {
    case "subagent": {
      return {
        ...snapshot,
        subagents: upsertBy(
          snapshot.subagents,
          event.item,
          (item) => item.sessionId
        ),
      };
    }
    case "job": {
      if (event.action === "removed") {
        return {
          ...snapshot,
          jobs: snapshot.jobs.filter((item) => item.id !== event.id),
        };
      }

      return {
        ...snapshot,
        jobs: upsertBy(snapshot.jobs, event.item, (item) => item.id),
      };
    }
    case "timer": {
      if (event.action === "removed") {
        return {
          ...snapshot,
          timers: snapshot.timers.filter((item) => item.id !== event.id),
        };
      }

      return {
        ...snapshot,
        timers: upsertBy(snapshot.timers, event.item, (item) => item.id),
      };
    }
    default: {
      // Every kind is listed above. An event from a newer server is not
      // understood, so the snapshot stays as it is.
      return snapshot;
    }
  }
}

/** Active subagents first, newest update first; the server's own order. */
function compareSubagents(
  left: BackgroundSubagentItem,
  right: BackgroundSubagentItem
): number {
  const leftActive = isActiveSubagentStatus(left.status) ? 0 : 1;
  const rightActive = isActiveSubagentStatus(right.status) ? 0 : 1;

  if (leftActive !== rightActive) {
    return leftActive - rightActive;
  }
  if (left.updatedAt !== right.updatedAt) {
    return right.updatedAt - left.updatedAt;
  }

  return left.sessionId.localeCompare(right.sessionId);
}

/** Active jobs first, newest start first; the server's own order. */
function compareJobs(
  left: BackgroundJobItem,
  right: BackgroundJobItem
): number {
  const leftActive = isActiveJobStatus(left.status) ? 0 : 1;
  const rightActive = isActiveJobStatus(right.status) ? 0 : 1;

  if (leftActive !== rightActive) {
    return leftActive - rightActive;
  }
  if (left.startedAt !== right.startedAt) {
    return right.startedAt - left.startedAt;
  }

  return left.id.localeCompare(right.id);
}

/** The timer that comes due first is the one to show first. */
function compareTimers(
  left: BackgroundTimerItem,
  right: BackgroundTimerItem
): number {
  if (left.dueAt !== right.dueAt) {
    return left.dueAt - right.dueAt;
  }

  return left.id.localeCompare(right.id);
}

/** The active work, in the order the panel draws it. */
export function listActiveActivities(
  snapshot: SessionBackgroundActivities
): BackgroundActivityEntry[] {
  return [
    ...snapshot.subagents
      .filter((item) => isActiveSubagentStatus(item.status))
      .toSorted(compareSubagents)
      .map((item): BackgroundActivityEntry => ({ kind: "subagent", item })),
    ...snapshot.jobs
      .filter((item) => isActiveJobStatus(item.status))
      .toSorted(compareJobs)
      .map((item): BackgroundActivityEntry => ({ kind: "job", item })),
    ...snapshot.timers
      .toSorted(compareTimers)
      .map((item): BackgroundActivityEntry => ({ kind: "timer", item })),
  ];
}

/** The counts the header and the chips show. */
export function backgroundActivityCounts(
  snapshot: SessionBackgroundActivities
): BackgroundActivityCounts {
  const subagents = snapshot.subagents.filter((item) =>
    isActiveSubagentStatus(item.status)
  ).length;
  const jobs = snapshot.jobs.filter((item) =>
    isActiveJobStatus(item.status)
  ).length;
  const timers = snapshot.timers.length;

  return { active: subagents + jobs + timers, jobs, subagents, timers };
}

/** Every unit of each kind, active first, in the order the view draws them. */
export function groupBackgroundActivitiesByKind(
  snapshot: SessionBackgroundActivities
): BackgroundActivityKindGroups {
  return {
    subagents: snapshot.subagents
      .toSorted(compareSubagents)
      .map((item): BackgroundSubagentEntry => ({ kind: "subagent", item })),
    jobs: snapshot.jobs
      .toSorted(compareJobs)
      .map((item): BackgroundJobEntry => ({ kind: "job", item })),
    timers: snapshot.timers
      .toSorted(compareTimers)
      .map((item): BackgroundTimerEntry => ({ kind: "timer", item })),
  };
}

/** Whether the snapshot holds anything a reader can act on. */
export function hasBackgroundActivity(
  snapshot: SessionBackgroundActivities
): boolean {
  return (
    snapshot.subagents.length > 0 ||
    snapshot.jobs.length > 0 ||
    snapshot.timers.length > 0
  );
}
