import type { ToolSet } from "ai";

import type { ContextBreakdown } from "./context-breakdown";
import { totalTokensOf } from "./turn-metrics";
import {
  isAgentStaticToolPart,
  isAgentTextPart,
  isAgentToolPart,
} from "./types";
import type { AgentPart, AgentStep } from "./types";

/** Maximum steps one turn returns in a single projected transcript page. */
export const MAX_STEP_LIMIT_PER_TURN = 50;

/** Default per-turn step caps for each built-in View Projection preset. */
export const DEFAULT_STEP_LIMIT_BY_PRESET: Record<
  ViewProjectionPreset,
  number
> = {
  concise: 8,
  standard: 8,
  detailed: 15,
};

/** Generate random lowercase hexadecimal bytes using Web Crypto. */
function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
}

/** Generate one W3C Trace Context trace id (32 lowercase hex chars). */
export function generateTraceId(): string {
  return randomHex(16);
}

/** Generate one W3C Trace Context span id (16 lowercase hex chars). */
export function generateSpanId(): string {
  return randomHex(8);
}

/** Format one W3C `traceparent` header value for cross-process propagation. */
export function formatTraceparent(traceId: string, spanId: string): string {
  return `00-${traceId}-${spanId}-01`;
}

/**
 * Canonical action categories for tools and spans (aligned with ATIF v2.0).
 *
 * Each category occupies one stable bit in `step_index.action_mask` so read-time
 * View Projection queries execute pure bitwise checks inside a covering index.
 */
export const ACTION_CATEGORIES = [
  "file_read",
  "file_edit",
  "search",
  "shell",
  "subagent",
  "deliverable",
  "artifact",
  "interaction",
  "memory",
  "web",
  "automation",
  "mcp",
  "other",
] as const;

export type ActionCategory = (typeof ACTION_CATEGORIES)[number];

export const ACTION_CATEGORY_BITS: Readonly<Record<ActionCategory, number>> = {
  file_read: 1,
  file_edit: 2,
  search: 4,
  shell: 8,
  subagent: 16,
  deliverable: 32,
  artifact: 64,
  interaction: 128,
  memory: 256,
  web: 512,
  automation: 1024,
  mcp: 2048,
  other: 4096,
};

/** Set one single-bit flag inside an integer bitmask without bitwise operators. */
function addMaskBit(mask: number, bit: number): number {
  if (bit <= 0) {
    return mask;
  }
  return Math.floor(mask / bit) % 2 === 0 ? mask + bit : mask;
}

/** Test whether one single-bit flag is set inside an integer bitmask. */
function hasMaskBit(mask: number, bit: number): boolean {
  return bit > 0 && Math.floor(mask / bit) % 2 === 1;
}

/** Encode a list of action categories into one integer bitmask. */
export function encodeActionMask(
  categories: readonly ActionCategory[]
): number {
  let mask = 0;
  for (const category of categories) {
    mask = addMaskBit(mask, ACTION_CATEGORY_BITS[category] ?? 0);
  }
  return mask;
}

/** Decode an integer `action_mask` back to its set of categories. */
export function decodeActionMask(mask: number): ActionCategory[] {
  const result: ActionCategory[] = [];
  for (const [category, bit] of Object.entries(ACTION_CATEGORY_BITS) as [
    ActionCategory,
    number,
  ][]) {
    if (hasMaskBit(mask, bit)) {
      result.push(category);
    }
  }
  return result;
}

const TOOL_CATEGORY_MAP: Readonly<Record<string, ActionCategory>> = {
  "read-file": "file_read",
  glob: "file_read",
  "write-file": "file_edit",
  "edit-file": "file_edit",
  "delete-file": "file_edit",
  grep: "search",
  "search-tools": "search",
  "search-transcripts": "search",
  "read-transcript": "search",
  "trace-overview": "search",
  "trace-query": "search",
  "trace-inspect": "search",
  bash: "shell",
  powershell: "shell",
  "job-list": "shell",
  "job-output": "shell",
  "create-subagent": "subagent",
  "send-message": "subagent",
  "list-agents": "subagent",
  "stop-agent": "subagent",
  task: "subagent",
  "present-deliverable": "deliverable",
  "present-artifact": "artifact",
  questionnaire: "interaction",
  "memory-list": "memory",
  "memory-read": "memory",
  "memory-write": "memory",
  "memory-edit": "memory",
  "memory-delete": "memory",
  "web-fetch": "web",
  "web-search": "web",
  "load-skill": "search",
  "list-bots": "automation",
  "get-bot": "automation",
  "create-bot": "automation",
  "update-bot": "automation",
};

/** Classify one tool name into a canonical `ActionCategory`. */
export function actionCategoryOfTool(
  toolName: string,
  options: { hasPluginView?: boolean; isMcp?: boolean } = {}
): ActionCategory {
  if (options.hasPluginView === true) {
    return "artifact";
  }
  const direct = TOOL_CATEGORY_MAP[toolName];
  if (direct !== undefined) {
    return direct;
  }
  if (
    toolName.startsWith("automation-") ||
    toolName.startsWith("timer-") ||
    toolName === "schedule-follow-up" ||
    toolName === "cancel-follow-up"
  ) {
    return "automation";
  }
  if (
    options.isMcp === true ||
    toolName.includes(":") ||
    toolName.startsWith("mcp__")
  ) {
    return "mcp";
  }
  return "other";
}

/**
 * Objective step facts stored in `step_index.facet_mask`.
 *
 * These flags record only what happened in a step, never a UI display policy.
 */
export type StepFacet =
  | "answer"
  | "text"
  | "reasoning"
  | "tool_call"
  | "plugin_view"
  | "deliverable"
  | "subagent"
  | "attention"
  | "error"
  | "retry";

export const STEP_FACET_BITS: Readonly<Record<StepFacet, number>> = {
  answer: 1,
  text: 2,
  reasoning: 4,
  tool_call: 8,
  plugin_view: 16,
  deliverable: 32,
  subagent: 64,
  attention: 128,
  error: 256,
  retry: 512,
};

/** Encode a list of step facets into one integer bitmask. */
export function encodeFacetMask(facets: readonly StepFacet[]): number {
  let mask = 0;
  for (const facet of facets) {
    mask = addMaskBit(mask, STEP_FACET_BITS[facet] ?? 0);
  }
  return mask;
}

const PROMINENT_FACETS: readonly StepFacet[] = [
  "answer",
  "plugin_view",
  "deliverable",
  "subagent",
  "attention",
];

/** Built-in bitmask for prominent steps surfaced in concise and standard modes. */
export const PROMINENT_FACET_MASK = encodeFacetMask(PROMINENT_FACETS);

/** Built-in View Projection presets. */
export type ViewProjectionPreset = "concise" | "standard" | "detailed";

/** Declarative read-time View Projection rule for transcript queries. */
export type ViewProjection = {
  /** Built-in preset; defaults to `"standard"`. */
  preset?: ViewProjectionPreset;
  /** Additional objective step facets to include. */
  includeFacets?: StepFacet[];
  /** Additional canonical action categories to include. */
  includeActionCategories?: ActionCategory[];
  /** Exact namespaced tags (`tool:*`, `entity:*`, `plugin:*`) to include. */
  includeTags?: string[];
  /** Maximum steps returned per turn; clamped to `MAX_STEP_LIMIT_PER_TURN`. */
  stepLimitPerTurn?: number;
};

/** Default projection preserving standard first-screen transcript density. */
export const DEFAULT_VIEW_PROJECTION: Required<
  Pick<ViewProjection, "preset" | "stepLimitPerTurn">
> = {
  preset: "standard",
  stepLimitPerTurn: DEFAULT_STEP_LIMIT_BY_PRESET.standard,
};

/** Resolved projection ready for SQL execution against `step_index` and `step_tag`. */
export type ResolvedViewProjection = {
  preset: ViewProjectionPreset;
  /** When true, return the newest `stepLimitPerTurn` visible steps per turn. */
  includeAllVisible: boolean;
  facetMask: number;
  actionMask: number;
  tags: string[];
  stepLimitPerTurn: number;
};

/** Compile one caller `ViewProjection` into an indexed query plan. */
export function resolveViewProjection(
  projection?: ViewProjection
): ResolvedViewProjection {
  const preset: ViewProjectionPreset = projection?.preset ?? "standard";
  const rawLimit =
    projection?.stepLimitPerTurn ?? DEFAULT_STEP_LIMIT_BY_PRESET[preset];
  const stepLimitPerTurn = Math.min(
    Math.max(Math.trunc(rawLimit), 1),
    MAX_STEP_LIMIT_PER_TURN
  );
  const actionMask =
    projection?.includeActionCategories === undefined
      ? 0
      : encodeActionMask(projection.includeActionCategories);
  const tags = [
    ...new Set(
      (projection?.includeTags ?? [])
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0)
    ),
  ];

  const includeAllVisible = preset === "detailed";

  return {
    preset,
    includeAllVisible,
    facetMask: includeAllVisible
      ? 0
      : encodeFacetMask([
          ...PROMINENT_FACETS,
          ...(projection?.includeFacets ?? []),
        ]),
    actionMask,
    tags,
    stepLimitPerTurn,
  };
}

/** Lifecycle statuses of one Trace Span. */
export const TRACE_SPAN_STATUSES = [
  "running",
  "done",
  "error",
  "denied",
  "canceled",
  "interrupted",
] as const;

/** Lifecycle status of one Trace Span. */
export type TraceSpanStatus = (typeof TRACE_SPAN_STATUSES)[number];

/** Normalized token accounting attached to a Trace Span. */
export type TraceSpanUsage = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
};

/** Compact prompt/message summary stored on an LLM Trace Span. */
export type TraceSpanRequestSummary = {
  messageCount: number;
  sectionCount: number;
  toolCount: number;
  compactionEpoch?: string;
};

/** Open scalar attribute bag for kind-specific span metadata. */
export type TraceSpanAttrs = Record<string, string | number | boolean | null>;

/**
 * Append-only `trace.span` event payload (`v: 1`) written on span settlement.
 *
 * `kind` is an open dotted string (`run`, `turn`, `llm`, `llm.retry`, `tool`,
 * `tool.exec`, `hook.pre`, `hook.post`, `approval.judge`, `approval.wait`,
 * `activity.subagent`, `activity.job`, `activity.timer`, `sidecar.compaction`,
 * `sidecar.title`, `sidecar.run_progress`, `sidecar.dreaming`, or any future
 * `<domain>.<op>`).
 */
export type TraceSpanEventPayload = {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  rootSessionId: string;
  kind: string;
  name: string;
  actionCategory?: ActionCategory;
  status: Exclude<TraceSpanStatus, "running">;
  entityKind?: string;
  entityId?: string;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  ttftMs?: number;
  tpotMs?: number;
  waitMs?: number;
  providerId?: string;
  modelId?: string;
  usage?: TraceSpanUsage;
  contextTokens?: number;
  requestDigest?: string;
  requestSummary?: TraceSpanRequestSummary;
  attrs?: TraceSpanAttrs;
  summary?: string;
  inputBytes?: number;
  outputBytes?: number;
  errorCode?: string;
  errorText?: string;
  refEventSeq?: number;
};

/** Live in-flight span held in memory before settlement. */
export type LiveTraceSpan = Omit<
  TraceSpanEventPayload,
  "status" | "endedAt" | "durationMs"
> & {
  sessionId: string;
  runId?: string | null;
  turnId?: string | null;
  stepId?: string | null;
  stepSeq?: number | null;
  status: "running";
};

/** Unified read model for one Trace Span returned by query APIs. */
export type TraceSpanRecord = {
  spanId: string;
  traceId: string;
  parentSpanId: string | null;
  sessionId: string;
  rootSessionId: string;
  runId?: string;
  turnId?: string;
  stepId?: string;
  stepSeq?: number;
  kind: string;
  name: string;
  actionCategory?: ActionCategory;
  status: TraceSpanStatus;
  entityKind?: string;
  entityId?: string;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  ttftMs?: number;
  tpotMs?: number;
  waitMs: number;
  providerId?: string;
  modelId?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  contextTokens?: number;
  requestDigest?: string;
  requestSummary?: TraceSpanRequestSummary;
  attrs?: TraceSpanAttrs;
  inputBytes?: number;
  outputBytes?: number;
  summary?: string;
  errorCode?: string;
  errorText?: string;
  eventSeq: number;
  refEventSeq?: number;
  isLive?: boolean;
};

/** Canonical time-ledger segment keys for Trace summary breakdowns. */
export type TraceSummarySegmentKey =
  | "model"
  | "tools"
  | "hooks"
  | "subagent"
  | "sidecar"
  | "other"
  | "wait";

/** One proportional segment in the Self/Total Trace time ledger. */
export type TraceSummarySegment = {
  key: TraceSummarySegmentKey;
  label: string;
  ms: number;
  tone: TraceSummarySegmentKey;
};

/** Aggregated timing and token ledger for either Self or Total scope. */
export type TraceScopeSummary = {
  scope: "self" | "total";
  wallDurationMs: number;
  activeDurationMs: number;
  waitTimeMs: number;
  modelTimeMs: number;
  toolTimeMs: number;
  toolWallTimeMs: number;
  hookAndJudgeTimeMs: number;
  sidecarTimeMs: number;
  spanCount: number;
  retryCount: number;
  errorCount: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    reasoning: number;
    total: number;
  };
  cacheHitRate: number;
  avgTtftMs?: number;
  avgTpotMs?: number;
  segments: TraceSummarySegment[];
};

export type TraceSidecarSummary = {
  kind: string;
  count: number;
  durationMs: number;
  totalTokens: number;
  errorCount: number;
};

export type TraceSubagentSummary = {
  sessionId: string;
  name: string;
  delegateBotId?: string;
  status: string;
  durationMs: number;
  totalTokens: number;
  cacheHitRate: number;
  spanCount: number;
  errorCount: number;
};

export type TraceActionCategorySummary = {
  category: ActionCategory;
  count: number;
  durationMs: number;
  errorCount: number;
  outputBytes: number;
};

export type TraceSpanHighlight = {
  spanId: string;
  sessionId: string;
  turnId?: string;
  kind: string;
  name: string;
  status: TraceSpanStatus;
  durationMs: number;
  totalTokens: number;
  outputBytes?: number;
  summary?: string;
  errorText?: string;
};

export type TraceExpensiveTurn = {
  turnId: string;
  sessionId: string;
  durationMs: number;
  activeDurationMs: number;
  waitTimeMs: number;
  totalTokens: number;
  retryCount: number;
  errorCount: number;
};

/** Full overview returned by `session.trace.overview` and `trace-overview`. */
export type TraceOverview = {
  sessionId: string;
  title: string;
  sessionKind: string;
  startedAt?: number;
  endedAt?: number;
  self: TraceScopeSummary;
  total: TraceScopeSummary;
  sidecars: TraceSidecarSummary[];
  subagents: TraceSubagentSummary[];
  byActionCategory: TraceActionCategorySummary[];
  slowestTools: TraceSpanHighlight[];
  largestOutputs: TraceSpanHighlight[];
  expensiveTurns: TraceExpensiveTurn[];
  recentErrors: TraceSpanHighlight[];
  activeSpans: TraceSpanRecord[];
  contextBreakdown?: {
    totalTokens: number;
    categories: Pick<
      ContextBreakdown["categories"][number],
      "key" | "tokens" | "share"
    >[];
  };
};

export const TRACE_SPAN_SORT_BY = [
  "started_at",
  "duration_ms",
  "total_tokens",
  "output_bytes",
] as const;

export type TraceSpanSortBy = (typeof TRACE_SPAN_SORT_BY)[number];

export type TraceQueryInput = {
  sessionId: string;
  turnId?: string;
  includeSubagents?: boolean;
  kinds?: string[];
  actionCategories?: ActionCategory[];
  toolNames?: string[];
  entityKind?: string;
  statuses?: TraceSpanStatus[];
  minDurationMs?: number;
  minTokens?: number;
  search?: string;
  sortBy?: TraceSpanSortBy;
  cursor?: number;
  limit?: number;
};

export type TraceQueryPage = {
  spans: TraceSpanRecord[];
  totalCount: number;
  hasMore: boolean;
  nextCursor?: number;
};

export type TracePromptSectionDetail = {
  id: string;
  priority: number;
  bytes: number;
  content?: string;
};

export type TraceSpanDetail = {
  span: TraceSpanRecord;
  toolInput?: unknown;
  toolOutput?: unknown;
  toolOutputTruncated?: boolean;
  toolOutputBytes?: number;
  request?: {
    model: string;
    providerId?: string;
    effort?: string;
    approvalPolicy?: string;
    promptBytes: number;
    toolsBytes: number;
    summary?: TraceSpanRequestSummary;
    promptSections: TracePromptSectionDetail[];
    toolNames?: string[];
  };
};

export type TraceRecentSessionEntry = {
  sessionId: string;
  title: string;
  kind: string;
  status: string;
  updatedAt: number;
  spanCount: number;
  totalDurationMs: number;
  totalTokens: number;
  errorCount: number;
};

/** Extracted objective index row + inverted tags for one settled step. */
export type ExtractedStepIndex = {
  stepId: string;
  stepSeq: number;
  stepType: AgentStep<ToolSet>["type"];
  status: string;
  createdAt: number;
  completedAt: number | null;
  eventSeq: number;
  facetMask: number;
  actionMask: number;
  hasAssistantText: boolean;
  tags: string[];
  durationMs: number | null;
  totalTokens: number | null;
};

const INLINE_VIEW_FENCE_RE = /```aify-view\b/u;

function isFailedToolInvocation(
  part: Extract<AgentPart<ToolSet>, { toolCallId: string }>
): boolean {
  if (part.state === "output-denied" || part.state === "output-error") {
    return true;
  }
  if (part.state !== "output-available") {
    return false;
  }
  const output = part.output as
    | { code?: unknown; metadata?: { status?: unknown } }
    | undefined;
  if (part.type === "tool-task" && output?.metadata?.status === "aborted") {
    return false;
  }
  return output?.code === "error";
}

function toolNameOfPart(
  part: Extract<AgentPart<ToolSet>, { toolCallId: string }>
): { toolName: string; isMcp: boolean } {
  if (isAgentStaticToolPart(part)) {
    return { toolName: part.type.slice("tool-".length), isMcp: false };
  }
  const dynamicName =
    typeof (part as { toolName?: unknown }).toolName === "string"
      ? (part as { toolName: string }).toolName
      : "unknown";
  return { toolName: dynamicName, isMcp: true };
}

function toolProducesPluginView(
  toolName: string,
  output: unknown
): { hasPluginView: boolean; pluginId?: string } {
  if (
    toolName === "present-artifact" ||
    toolName.startsWith("aify-artifacts:")
  ) {
    return { hasPluginView: true, pluginId: "aify-artifacts" };
  }
  if (typeof output !== "object" || output === null) {
    return { hasPluginView: false };
  }
  const record = output as {
    metadata?: {
      pluginView?: unknown;
      pluginId?: unknown;
      artifact?: unknown;
      uiResourceUri?: unknown;
    };
    _meta?: { ui?: unknown };
  };
  const hasView =
    record.metadata?.pluginView !== undefined ||
    record.metadata?.artifact !== undefined ||
    record.metadata?.uiResourceUri !== undefined ||
    record._meta?.ui !== undefined;
  const pluginId =
    typeof record.metadata?.pluginId === "string"
      ? record.metadata.pluginId
      : undefined;
  return {
    hasPluginView: hasView,
    ...(pluginId === undefined ? {} : { pluginId }),
  };
}

/**
 * Extract pure objective facets, action bitmask, and inverted tags from one step.
 *
 * Notice `answer` is NOT set here for every text step; `StepIndexStore` sets
 * the `answer` bit solely on the latest assistant step with non-empty text so
 * concise and standard projections stay exact across multi-step turns.
 */
export function extractStepIndexEntry(
  step: AgentStep<ToolSet>,
  stepSeq: number,
  eventSeq: number
): ExtractedStepIndex {
  let facetMask = 0;
  let actionMask = 0;
  let hasAssistantText = false;
  const tags = new Set<string>();

  if (step.status === "error") {
    facetMask = addMaskBit(facetMask, STEP_FACET_BITS.error);
    facetMask = addMaskBit(facetMask, STEP_FACET_BITS.attention);
  } else if (step.status === "wait_review") {
    facetMask = addMaskBit(facetMask, STEP_FACET_BITS.attention);
  }

  for (const part of step.content as AgentPart<ToolSet>[]) {
    if (isAgentTextPart(part)) {
      if (part.text.trim().length > 0) {
        facetMask = addMaskBit(facetMask, STEP_FACET_BITS.text);
        if (step.type === "assistant") {
          hasAssistantText = true;
          if (INLINE_VIEW_FENCE_RE.test(part.text)) {
            facetMask = addMaskBit(facetMask, STEP_FACET_BITS.plugin_view);
            tags.add("entity:plugin_view");
          }
        }
      }
      continue;
    }

    if (part.type === "reasoning") {
      facetMask = addMaskBit(facetMask, STEP_FACET_BITS.reasoning);
      continue;
    }

    if (part.type === "retry") {
      facetMask = addMaskBit(facetMask, STEP_FACET_BITS.retry);
      continue;
    }

    if (part.type === "compaction") {
      tags.add("entity:compaction");
      continue;
    }

    if (!isAgentToolPart(part)) {
      continue;
    }

    facetMask = addMaskBit(facetMask, STEP_FACET_BITS.tool_call);
    const { toolName, isMcp } = toolNameOfPart(part);
    tags.add(`tool:${toolName}`);

    const viewInfo = toolProducesPluginView(toolName, part.output);
    if (viewInfo.hasPluginView) {
      facetMask = addMaskBit(facetMask, STEP_FACET_BITS.plugin_view);
      tags.add("entity:artifact");
      tags.add("entity:plugin_view");
      if (viewInfo.pluginId !== undefined) {
        tags.add(`plugin:${viewInfo.pluginId}`);
      }
    }

    const category = actionCategoryOfTool(toolName, {
      hasPluginView: viewInfo.hasPluginView,
      isMcp,
    });
    actionMask = addMaskBit(actionMask, ACTION_CATEGORY_BITS[category]);
    tags.add(`cat:${category}`);

    if (isFailedToolInvocation(part)) {
      facetMask = addMaskBit(facetMask, STEP_FACET_BITS.error);
    }

    if (part.state === "approval-requested" && !part.approval?.isAutomatic) {
      facetMask = addMaskBit(facetMask, STEP_FACET_BITS.attention);
      tags.add(
        toolName === "questionnaire"
          ? "entity:questionnaire"
          : "entity:approval"
      );
    }

    if (part.state === "output-available") {
      const output = part.output as
        | {
            code?: unknown;
            metadata?: {
              sessionId?: unknown;
              jobId?: unknown;
              deliverable?: unknown;
            };
          }
        | undefined;
      const metadata = output?.metadata;
      if (
        typeof metadata?.sessionId === "string" &&
        metadata.sessionId.length > 0 &&
        (toolName === "create-subagent" || toolName === "task")
      ) {
        facetMask = addMaskBit(facetMask, STEP_FACET_BITS.subagent);
        tags.add("entity:subagent");
      }
      if (typeof metadata?.jobId === "string" && metadata.jobId.length > 0) {
        tags.add("entity:job");
      }
      if (
        toolName === "present-deliverable" &&
        output?.code !== "error" &&
        metadata?.deliverable !== undefined
      ) {
        facetMask = addMaskBit(facetMask, STEP_FACET_BITS.deliverable);
        tags.add("entity:deliverable");
      }
    }
  }

  let durationMs: number | null = null;
  let totalTokens: number | null = null;
  if (step.type === "assistant") {
    const perf = step.metadata?.performance;
    if (
      perf !== undefined &&
      typeof perf.stepTimeMs === "number" &&
      Number.isFinite(perf.stepTimeMs)
    ) {
      durationMs = Math.max(0, Math.round(perf.stepTimeMs));
    } else if (typeof step.completedAt === "number") {
      durationMs = Math.max(0, Math.round(step.completedAt - step.createdAt));
    }
    const tokens = totalTokensOf(step.usage);
    if (tokens !== undefined) {
      totalTokens = tokens;
    }
  } else if (typeof step.completedAt === "number") {
    durationMs = Math.max(0, Math.round(step.completedAt - step.createdAt));
  }

  return {
    stepId: step.id,
    stepSeq,
    stepType: step.type,
    status: step.status,
    createdAt: step.createdAt,
    completedAt: step.completedAt ?? null,
    eventSeq,
    facetMask,
    actionMask,
    hasAssistantText,
    tags: [...tags].toSorted(),
    durationMs,
    totalTokens,
  };
}
