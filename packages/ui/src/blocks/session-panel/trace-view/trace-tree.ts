import type { WaterfallData } from "@ui-sdk/react/waterfall";
import type { TraceSpanRecord } from "@workspace/agent-client";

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
  retryLabel = "retry"
): WaterfallData {
  return nodes.map((node) => {
    const children = toWaterfallData(node.children, retryLabel);
    return {
      value: node.id,
      label: spanLabel(node.span, retryLabel),
      start: node.startOffsetMs,
      duration: Math.max(1, node.span.durationMs),
      ...(children.length > 0 ? { children } : {}),
    };
  });
}
