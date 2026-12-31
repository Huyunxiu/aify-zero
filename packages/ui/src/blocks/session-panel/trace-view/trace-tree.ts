import type { WaterfallData } from "@ui-sdk/react/waterfall";
import type { TraceSpanRecord } from "@workspace/agent-client";

import { i18n } from "../../../i18n";

export type TraceSpanCategory =
  | "model"
  | "tool"
  | "hook"
  | "wait"
  | "subagent"
  | "job"
  | "sidecar"
  | "error"
  | "structure";

export type TraceKindFilter =
  | "all"
  | "llm"
  | "tools"
  | "subagents"
  | "jobs"
  | "sidecars"
  | "errors";

export type TraceSortMode = "timeline" | "duration" | "size";

export const TRACE_KIND_FILTERS: readonly TraceKindFilter[] = [
  "all",
  "llm",
  "tools",
  "subagents",
  "jobs",
  "sidecars",
  "errors",
];

export const TRACE_SORT_MODES: readonly TraceSortMode[] = [
  "timeline",
  "duration",
  "size",
];

/** Tree node wrapping one `TraceSpanRecord` with normalized axis timing. */
export type TraceSpanNode = {
  readonly id: string;
  readonly span: TraceSpanRecord;
  /** Offset in ms relative to the trace's earliest start timestamp. */
  readonly startOffsetMs: number;
  readonly children: readonly TraceSpanNode[];
};

export type FlatSpanNode = {
  readonly node: TraceSpanNode;
  readonly depth: number;
};

/** One idle interval that the timeline displays shorter than it happened. */
export type TraceCompressedIdle = {
  readonly startMs: number;
  readonly endMs: number;
  readonly displayStartMs: number;
  readonly displayDurationMs: number;
};

/** How real offsets map to the compressed Waterfall axis. */
export type TraceTimeScale = {
  /** Width of the displayed axis after long idle gaps are compressed. */
  readonly displayDurationMs: number;
  /** Wait spans whose bars no longer represent real time. */
  readonly compressedWaitIds: ReadonlySet<string>;
  /** Long idle gaps that the display shortened. */
  readonly compressedIdle: readonly TraceCompressedIdle[];
  /** Map a real offset from the trace start to the displayed axis. */
  readonly toDisplayMs: (offsetMs: number) => number;
};

const NO_COMPRESSED_WAITS: ReadonlySet<string> = new Set();
const MIN_COMPRESSIBLE_IDLE_MS = 1000;

type TimeInterval = {
  readonly startMs: number;
  readonly endMs: number;
};

type CompressedInterval = TimeInterval & {
  readonly displayDurationMs: number;
};

function mergeIntervals(
  intervals: readonly TimeInterval[]
): readonly TimeInterval[] {
  const sorted = intervals
    .filter((interval) => interval.endMs > interval.startMs)
    .toSorted((left, right) => left.startMs - right.startMs);
  const merged: TimeInterval[] = [];

  for (const interval of sorted) {
    const last = merged.at(-1);
    if (last === undefined || interval.startMs > last.endMs) {
      merged.push(interval);
    } else if (interval.endMs > last.endMs) {
      merged[merged.length - 1] = {
        endMs: interval.endMs,
        startMs: last.startMs,
      };
    }
  }

  return merged;
}

function isWaitSpanKind(kind: string): boolean {
  return kind === "approval.wait" || kind === "activity.timer";
}

function isStructureSpanKind(kind: string): boolean {
  return kind === "run" || kind === "turn";
}

function identityTimeScale(displayDurationMs: number): TraceTimeScale {
  return {
    compressedIdle: [],
    compressedWaitIds: NO_COMPRESSED_WAITS,
    displayDurationMs,
    toDisplayMs: (offsetMs) => offsetMs,
  };
}

/**
 * Compress long idle gaps.
 *
 * An idle gap is a time with no work outside its containers. A wait span, such
 * as an approval wait or a timer, is one such gap. The space between two turns
 * is another. A short gap keeps its real width. A long gap keeps a visible
 * share, but gives the rest of its width to the active spans. The real duration
 * stays in every label.
 * @param spans - all spans in the trace.
 * @param baseStartedAt - the earliest span start.
 * @param axisDurationMs - the real duration of the trace.
 * @returns the display scale, the bars it changed, and the gaps it shortened.
 */
export function buildTraceTimeScale(
  spans: readonly TraceSpanRecord[],
  baseStartedAt: number,
  axisDurationMs: number
): TraceTimeScale {
  if (spans.length === 0 || axisDurationMs <= 0) {
    return identityTimeScale(axisDurationMs);
  }

  const waits = spans.filter(
    (span) => isWaitSpanKind(span.kind) && span.endedAt > span.startedAt
  );
  const childrenByParent = new Map<string, TimeInterval[]>();
  for (const span of spans) {
    if (span.parentSpanId === null) {
      continue;
    }
    const startMs = span.startedAt - baseStartedAt;
    const endMs = span.endedAt - baseStartedAt;
    if (endMs <= startMs) {
      continue;
    }
    const children = childrenByParent.get(span.parentSpanId) ?? [];
    children.push({ endMs, startMs });
    childrenByParent.set(span.parentSpanId, children);
  }

  const active: TimeInterval[] = [];
  for (const span of spans) {
    if (isWaitSpanKind(span.kind) || isStructureSpanKind(span.kind)) {
      continue;
    }
    const startMs = span.startedAt - baseStartedAt;
    const endMs = span.endedAt - baseStartedAt;
    if (endMs <= startMs) {
      continue;
    }
    const children = mergeIntervals(
      (childrenByParent.get(span.spanId) ?? []).flatMap((child) => {
        const childStartMs = Math.max(startMs, child.startMs);
        const childEndMs = Math.min(endMs, child.endMs);
        return childEndMs > childStartMs
          ? [{ endMs: childEndMs, startMs: childStartMs }]
          : [];
      })
    );
    let cursorMs = startMs;
    for (const child of children) {
      if (child.startMs > cursorMs) {
        active.push({ endMs: child.startMs, startMs: cursorMs });
      }
      if (child.endMs > cursorMs) {
        cursorMs = child.endMs;
      }
    }
    if (cursorMs < endMs) {
      active.push({ endMs, startMs: cursorMs });
    }
  }

  const activeIntervals = mergeIntervals(active);
  const idle: TimeInterval[] = [];
  let cursorMs = 0;
  for (const interval of activeIntervals) {
    if (interval.startMs > cursorMs) {
      idle.push({ endMs: interval.startMs, startMs: cursorMs });
    }
    if (interval.endMs > cursorMs) {
      cursorMs = interval.endMs;
    }
  }
  if (cursorMs < axisDurationMs) {
    idle.push({ endMs: axisDurationMs, startMs: cursorMs });
  }

  const compressibleIdle = idle.filter(
    (interval) => interval.endMs - interval.startMs >= MIN_COMPRESSIBLE_IDLE_MS
  );
  const totalIdleMs = compressibleIdle.reduce(
    (total, interval) => total + interval.endMs - interval.startMs,
    0
  );
  const baseMs = Math.max(0, axisDurationMs - totalIdleMs);
  // Keep all compressed idle within 20 percent of the displayed axis.
  const idleBudgetMs = baseMs / 4;
  if (
    compressibleIdle.length === 0 ||
    baseMs === 0 ||
    totalIdleMs <= idleBudgetMs
  ) {
    return identityTimeScale(axisDurationMs);
  }

  const scale = idleBudgetMs / totalIdleMs;
  const compressed: readonly CompressedInterval[] = compressibleIdle.map(
    (interval) => ({
      ...interval,
      displayDurationMs: Math.max(
        1,
        (interval.endMs - interval.startMs) * scale
      ),
    })
  );

  const toDisplayMs = (offsetMs: number): number => {
    let displayMs = offsetMs;
    for (const interval of compressed) {
      if (offsetMs <= interval.startMs) {
        break;
      }
      if (offsetMs < interval.endMs) {
        const elapsedMs = offsetMs - interval.startMs;
        displayMs -=
          elapsedMs -
          elapsedMs *
            (interval.displayDurationMs / (interval.endMs - interval.startMs));
        break;
      }
      displayMs -=
        interval.endMs - interval.startMs - interval.displayDurationMs;
    }

    return displayMs;
  };

  const compressedWaitIds = new Set<string>();
  for (const wait of waits) {
    const actualMs = wait.endedAt - wait.startedAt;
    const displayedMs =
      toDisplayMs(wait.endedAt - baseStartedAt) -
      toDisplayMs(wait.startedAt - baseStartedAt);
    if (displayedMs < actualMs - 1e-6) {
      compressedWaitIds.add(wait.spanId);
    }
  }

  return {
    compressedIdle: compressed.map((interval) => ({
      displayDurationMs: interval.displayDurationMs,
      displayStartMs: toDisplayMs(interval.startMs),
      endMs: interval.endMs,
      startMs: interval.startMs,
    })),
    compressedWaitIds,
    displayDurationMs: toDisplayMs(axisDurationMs),
    toDisplayMs,
  };
}

/** Whether a span ended in an error or denial state. */
export function isErrorSpan(span: TraceSpanRecord): boolean {
  return span.status === "error" || span.status === "denied";
}

/** Map a span's kind and status to one visual color category. */
export function spanCategory(span: TraceSpanRecord): TraceSpanCategory {
  if (span.status === "error" || span.status === "denied") {
    return "error";
  }
  if (span.kind === "llm" || span.kind === "llm.retry") {
    return "model";
  }
  if (span.kind === "tool" || span.kind === "tool.exec") {
    return "tool";
  }
  if (
    span.kind === "hook.pre" ||
    span.kind === "hook.post" ||
    span.kind === "approval.judge"
  ) {
    return "hook";
  }
  if (span.kind === "approval.wait") {
    return "wait";
  }
  if (span.kind === "activity.subagent") {
    return "subagent";
  }
  if (span.kind === "activity.job" || span.kind === "activity.timer") {
    return "job";
  }
  if (span.kind.startsWith("sidecar.")) {
    return "sidecar";
  }
  return "structure";
}

/** Concise row label for one span. */
export function spanLabel(span: TraceSpanRecord, retryLabel = "retry"): string {
  if (span.kind === "run") {
    return i18n.t("trace.kinds.run");
  }
  if (span.kind === "turn") {
    return i18n.t("trace.kinds.turn");
  }
  if (span.kind === "llm.retry") {
    return span.errorCode === undefined
      ? retryLabel
      : `${retryLabel} · ${span.errorCode}`;
  }
  return span.name;
}

/** Build a parent-child span forest from flat `TraceSpanRecord` rows. */
export function buildSpanForest(spans: readonly TraceSpanRecord[]): {
  readonly roots: readonly TraceSpanNode[];
  readonly baseStartedAt: number;
  readonly axisDurationMs: number;
} {
  if (spans.length === 0) {
    return { roots: [], baseStartedAt: 0, axisDurationMs: 1 };
  }

  let baseStartedAt = spans[0]!.startedAt;
  let maxEndedAt = spans[0]!.endedAt;
  for (const span of spans) {
    if (span.startedAt < baseStartedAt) {
      baseStartedAt = span.startedAt;
    }
    if (span.endedAt > maxEndedAt) {
      maxEndedAt = span.endedAt;
    }
  }

  const byId = new Map<string, TraceSpanRecord>();
  for (const span of spans) {
    byId.set(span.spanId, span);
  }

  const childrenMap = new Map<string, TraceSpanRecord[]>();
  const rootRecords: TraceSpanRecord[] = [];

  for (const span of spans) {
    const parentId = span.parentSpanId;
    if (parentId !== null && parentId !== span.spanId && byId.has(parentId)) {
      const list = childrenMap.get(parentId) ?? [];
      list.push(span);
      childrenMap.set(parentId, list);
    } else {
      rootRecords.push(span);
    }
  }

  const visited = new Set<string>();
  const toNode = (span: TraceSpanRecord): TraceSpanNode => {
    visited.add(span.spanId);
    const rawChildren = (childrenMap.get(span.spanId) ?? []).filter(
      (child) => !visited.has(child.spanId)
    );
    rawChildren.sort(
      (a, b) => a.startedAt - b.startedAt || a.eventSeq - b.eventSeq
    );
    return {
      id: span.spanId,
      span,
      startOffsetMs: Math.max(0, span.startedAt - baseStartedAt),
      children: rawChildren.map(toNode),
    };
  };

  rootRecords.sort(
    (a, b) => a.startedAt - b.startedAt || a.eventSeq - b.eventSeq
  );
  const roots = rootRecords.map(toNode);
  const axisDurationMs = Math.max(1, maxEndedAt - baseStartedAt);

  return { roots, baseStartedAt, axisDurationMs };
}

export function flattenForest(
  nodes: readonly TraceSpanNode[],
  depth = 0
): readonly FlatSpanNode[] {
  return nodes.flatMap((node): FlatSpanNode[] => [
    { node, depth },
    ...flattenForest(node.children, depth + 1),
  ]);
}

export function collectBranchIds(nodes: readonly TraceSpanNode[]): string[] {
  return nodes.flatMap((node) => {
    if (node.children.length === 0) {
      return [];
    }
    return [node.id, ...collectBranchIds(node.children)];
  });
}

/** Expand top levels (`run`, `turn`, `llm`, `tool`, `activity.subagent`) by default. */
export function collectDefaultExpanded(
  nodes: readonly TraceSpanNode[],
  depth = 0
): string[] {
  const out: string[] = [];
  for (const node of nodes) {
    if (node.children.length === 0) {
      continue;
    }
    if (depth < 4) {
      out.push(node.id);
      out.push(...collectDefaultExpanded(node.children, depth + 1));
    }
  }
  return out;
}

export function findSpanNode(
  nodes: readonly TraceSpanNode[],
  id: string | null
): TraceSpanNode | undefined {
  if (id === null) {
    return undefined;
  }
  for (const node of nodes) {
    if (node.id === id) {
      return node;
    }
    const found = findSpanNode(node.children, id);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

/** Resolve a focus request (`focusSpanId` or `focusTurnId`) to a concrete span id. */
export function resolveFocusSpanId(
  nodes: readonly TraceSpanNode[],
  target: { readonly focusSpanId?: string; readonly focusTurnId?: string }
): string | null {
  if (target.focusSpanId !== undefined) {
    const found = findSpanNode(nodes, target.focusSpanId);
    if (found !== undefined) {
      return found.id;
    }
  }
  if (target.focusTurnId !== undefined) {
    const flat = flattenForest(nodes);
    const turnSpan = flat.find(
      ({ node }) =>
        node.span.kind === "turn" && node.span.turnId === target.focusTurnId
    );
    if (turnSpan !== undefined) {
      return turnSpan.node.id;
    }
    const anyInTurn = flat.find(
      ({ node }) => node.span.turnId === target.focusTurnId
    );
    if (anyInTurn !== undefined) {
      return anyInTurn.node.id;
    }
  }
  return null;
}

function matchesKind(
  span: TraceSpanRecord,
  filter: TraceKindFilter,
  insideSubagent: boolean
): boolean {
  switch (filter) {
    case "all": {
      return true;
    }
    case "llm": {
      return span.kind === "llm" || span.kind === "llm.retry";
    }
    case "tools": {
      return (
        span.kind === "tool" ||
        span.kind === "tool.exec" ||
        span.kind === "hook.pre" ||
        span.kind === "hook.post" ||
        span.kind === "approval.judge" ||
        span.kind === "approval.wait"
      );
    }
    case "subagents": {
      return span.kind === "activity.subagent" || insideSubagent;
    }
    case "jobs": {
      return span.kind === "activity.job" || span.kind === "activity.timer";
    }
    case "sidecars": {
      return span.kind.startsWith("sidecar.");
    }
    case "errors": {
      return isErrorSpan(span);
    }
    default: {
      return false;
    }
  }
}

function matchesQuery(span: TraceSpanRecord, query: string): boolean {
  if (query === "") {
    return true;
  }

  return [
    spanLabel(span),
    span.name,
    span.kind,
    span.summary ?? "",
    span.errorText ?? "",
    span.errorCode ?? "",
    span.modelId ?? "",
  ]
    .join(" ")
    .toLowerCase()
    .includes(query);
}

function countMatches(
  nodes: readonly TraceSpanNode[],
  filter: TraceKindFilter,
  insideSubagent: boolean
): number {
  let count = 0;
  for (const node of nodes) {
    const nextInside = insideSubagent || node.span.kind === "activity.subagent";
    if (matchesKind(node.span, filter, insideSubagent)) {
      count += 1;
    }
    count += countMatches(node.children, filter, nextInside);
  }
  return count;
}

/** Count spans matching each built-in kind filter pill. */
export function computeFilterCounts(
  roots: readonly TraceSpanNode[]
): Record<TraceKindFilter, number> {
  return Object.fromEntries(
    TRACE_KIND_FILTERS.map((filter) => [
      filter,
      countMatches(roots, filter, false),
    ])
  ) as Record<TraceKindFilter, number>;
}

function filterNodes(
  nodes: readonly TraceSpanNode[],
  filter: TraceKindFilter,
  query: string,
  insideSubagent: boolean
): TraceSpanNode[] {
  const matches: TraceSpanNode[] = [];

  for (const node of nodes) {
    const nextInside = insideSubagent || node.span.kind === "activity.subagent";
    const children = filterNodes(node.children, filter, query, nextInside);
    const selfMatches =
      matchesKind(node.span, filter, insideSubagent) &&
      matchesQuery(node.span, query);

    if (selfMatches || children.length > 0) {
      matches.push({
        ...node,
        children,
      });
    }
  }

  return matches;
}

function subtreeWeight(node: TraceSpanNode): number {
  let largest = Math.max(node.span.totalTokens, node.span.outputBytes ?? 0);
  for (const child of node.children) {
    largest = Math.max(largest, subtreeWeight(child));
  }
  return largest;
}

function compareNodes(
  a: TraceSpanNode,
  b: TraceSpanNode,
  sort: TraceSortMode
): number {
  if (sort === "duration") {
    return b.span.durationMs - a.span.durationMs;
  }
  if (sort === "size") {
    return subtreeWeight(b) - subtreeWeight(a);
  }
  return a.startOffsetMs - b.startOffsetMs;
}

function sortNodes(
  nodes: readonly TraceSpanNode[],
  sort: TraceSortMode
): TraceSpanNode[] {
  const mapped = nodes.map((node) => ({
    ...node,
    children: sortNodes(node.children, sort),
  }));

  if (sort === "timeline") {
    return mapped;
  }

  return mapped.toSorted((a, b) => compareNodes(a, b, sort));
}

/** Filter and sort one span forest cleanly without mutating the source tree. */
export function querySpanForest(
  roots: readonly TraceSpanNode[],
  filter: TraceKindFilter,
  query: string,
  sort: TraceSortMode
): TraceSpanNode[] {
  const normalized = query.trim().toLowerCase();
  const filtered =
    filter === "all" && normalized === ""
      ? roots
      : filterNodes(roots, filter, normalized, false);
  return sortNodes(filtered, sort);
}

/** Convert a span forest into `@ui-sdk/react/waterfall` items. */
export function toWaterfallData(
  nodes: readonly TraceSpanNode[],
  retryLabel = "retry",
  toDisplayMs: (offsetMs: number) => number = (offsetMs) => offsetMs
): WaterfallData {
  return nodes.map((node) => {
    const children = toWaterfallData(node.children, retryLabel, toDisplayMs);
    const start = toDisplayMs(node.startOffsetMs);
    const end = toDisplayMs(
      node.startOffsetMs + Math.max(0, node.span.endedAt - node.span.startedAt)
    );
    return {
      value: node.id,
      label: spanLabel(node.span, retryLabel),
      start,
      duration: Math.max(1, end - start),
      ...(children.length > 0 ? { children } : {}),
    };
  });
}
