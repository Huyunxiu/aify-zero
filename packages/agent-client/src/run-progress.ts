import type { JSONValue } from "./types";

/** Built-in extension id for Run Progress sidecar updates (ADR-0093). */
export const RUN_PROGRESS_PLUGIN_ID = "builtin.run-progress";

/** Transient extension signal kind carrying a Run Progress snapshot. */
export const RUN_PROGRESS_SIGNAL_KIND = "run-progress";

const RUN_PROGRESS_PHASES = ["active", "settled"] as const;
export type RunProgressPhase = (typeof RUN_PROGRESS_PHASES)[number];

export const RUN_PROGRESS_ITEM_STATUSES = [
  "pending",
  "in_progress",
  "done",
  "failed",
] as const;
export type RunProgressItemStatus = (typeof RUN_PROGRESS_ITEM_STATUSES)[number];

const RUN_PROGRESS_SOURCES = ["model", "rules"] as const;
export type RunProgressSource = (typeof RUN_PROGRESS_SOURCES)[number];

const RUN_PROGRESS_RULE_CATEGORIES = [
  "explore",
  "edit",
  "test",
  "command",
  "web",
  "subagent",
  "tool",
] as const;
export type RunProgressRuleCategory =
  (typeof RUN_PROGRESS_RULE_CATEGORIES)[number];

/** Structured rule hint so rule-derived labels can localize in the UI. */
export type RunProgressRule = {
  readonly category: RunProgressRuleCategory;
  readonly target?: string;
};

export type RunProgressItem = {
  readonly id: string;
  readonly label: string;
  readonly status: RunProgressItemStatus;
  readonly rule?: RunProgressRule;
};

/** Live read-only progress snapshot derived for an active Run (ADR-0093). */
export type RunProgressSnapshot = {
  readonly phase: RunProgressPhase;
  readonly summary: string;
  readonly summaryRule?: RunProgressRule;
  readonly completed: number;
  readonly total: number;
  readonly items: readonly RunProgressItem[];
  readonly source: RunProgressSource;
  /** Monotonic revision within one Run; guards against out-of-order updates. */
  readonly revision: number;
  readonly updatedAt: number;
};

const PHASE_SET = new Set<string>(RUN_PROGRESS_PHASES);
const STATUS_SET = new Set<string>(RUN_PROGRESS_ITEM_STATUSES);
const SOURCE_SET = new Set<string>(RUN_PROGRESS_SOURCES);
const RULE_CATEGORY_SET = new Set<string>(RUN_PROGRESS_RULE_CATEGORIES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseRule(value: unknown): RunProgressRule | undefined | null {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    return null;
  }
  if (
    typeof value.category !== "string" ||
    !RULE_CATEGORY_SET.has(value.category)
  ) {
    return null;
  }
  if (value.target !== undefined) {
    const target = nonEmptyString(value.target);
    if (target === undefined) {
      return null;
    }
    return {
      category: value.category as RunProgressRuleCategory,
      target,
    };
  }
  return { category: value.category as RunProgressRuleCategory };
}

function parseItem(value: unknown): RunProgressItem | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const id = nonEmptyString(value.id);
  const label = nonEmptyString(value.label);
  if (
    id === undefined ||
    label === undefined ||
    typeof value.status !== "string" ||
    !STATUS_SET.has(value.status)
  ) {
    return undefined;
  }
  const rule = parseRule(value.rule);
  if (rule === null) {
    return undefined;
  }
  return {
    id,
    label,
    status: value.status as RunProgressItemStatus,
    ...(rule === undefined ? {} : { rule }),
  };
}

/**
 * Validate a Run Progress payload at the stream boundary.
 *
 * Returns `undefined` when any required field or invariant fails so malformed
 * signals never corrupt UI state.
 */
export function parseRunProgressSnapshot(
  payload: unknown
): RunProgressSnapshot | undefined {
  if (!isRecord(payload)) {
    return undefined;
  }
  if (typeof payload.phase !== "string" || !PHASE_SET.has(payload.phase)) {
    return undefined;
  }
  const summary = nonEmptyString(payload.summary);
  if (summary === undefined) {
    return undefined;
  }
  const summaryRule = parseRule(payload.summaryRule);
  if (summaryRule === null) {
    return undefined;
  }
  if (typeof payload.source !== "string" || !SOURCE_SET.has(payload.source)) {
    return undefined;
  }
  if (
    typeof payload.completed !== "number" ||
    typeof payload.total !== "number" ||
    !Number.isSafeInteger(payload.completed) ||
    !Number.isSafeInteger(payload.total) ||
    payload.completed < 0 ||
    payload.total < 1 ||
    payload.completed > payload.total
  ) {
    return undefined;
  }
  if (
    typeof payload.revision !== "number" ||
    !Number.isSafeInteger(payload.revision) ||
    payload.revision < 1
  ) {
    return undefined;
  }
  if (
    typeof payload.updatedAt !== "number" ||
    !Number.isFinite(payload.updatedAt)
  ) {
    return undefined;
  }
  if (!Array.isArray(payload.items) || payload.items.length === 0) {
    return undefined;
  }
  const items: RunProgressItem[] = [];
  for (const entry of payload.items) {
    const parsed = parseItem(entry);
    if (parsed === undefined) {
      return undefined;
    }
    items.push(parsed);
  }

  return {
    phase: payload.phase as RunProgressPhase,
    summary,
    ...(summaryRule === undefined ? {} : { summaryRule }),
    completed: payload.completed,
    total: payload.total,
    items,
    source: payload.source as RunProgressSource,
    revision: payload.revision,
    updatedAt: payload.updatedAt,
  };
}

/** Serialize a validated Run Progress snapshot to a plain JSON value for `api.stream.signal`. */
export function runProgressToJSON(snapshot: RunProgressSnapshot): JSONValue {
  return {
    phase: snapshot.phase,
    summary: snapshot.summary,
    ...(snapshot.summaryRule === undefined
      ? {}
      : {
          summaryRule: {
            category: snapshot.summaryRule.category,
            ...(snapshot.summaryRule.target === undefined
              ? {}
              : { target: snapshot.summaryRule.target }),
          },
        }),
    completed: snapshot.completed,
    total: snapshot.total,
    items: snapshot.items.map((item) => ({
      id: item.id,
      label: item.label,
      status: item.status,
      ...(item.rule === undefined
        ? {}
        : {
            rule: {
              category: item.rule.category,
              ...(item.rule.target === undefined
                ? {}
                : { target: item.rule.target }),
            },
          }),
    })),
    source: snapshot.source,
    revision: snapshot.revision,
    updatedAt: snapshot.updatedAt,
  };
}
