import type {
  TraceOverview,
  TracePromptSectionDetail,
  TraceScopeSummary,
  TraceSpanDetail,
  TraceSpanRecord,
  TraceSummarySegment,
} from "@workspace/agent-client";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@workspace/ui/components/code-block";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@workspace/ui/components/collapsible";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@workspace/ui/components/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@workspace/ui/components/input-group";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import {
  ActivityIcon,
  ChevronRightIcon,
  ClockIcon,
  GaugeIcon,
  LayersIcon,
  LoaderCircleIcon,
  PlugIcon,
  SearchIcon,
  ShieldQuestionIcon,
  SparklesIcon,
} from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import type * as React from "react";
import { useTranslation } from "react-i18next";

import { ModelLogo } from "../../model-logo";
import { StepIcon, stepIconForTool } from "../../steps/step-icon";
import {
  formatBytes,
  formatClock,
  formatDuration,
  formatExactTokens,
  formatPercent,
  formatTokenEntries,
  formatTokens,
  formatTtft,
} from "./trace-format";
import { spanCategory, spanLabel } from "./trace-tree";
import type { TraceSpanNode } from "./trace-tree";

const TONE_FILL: Record<TraceSummarySegment["tone"], string> = {
  model: "bg-chart-1",
  tools: "bg-chart-2",
  hooks: "bg-muted-foreground/50",
  subagent: "bg-chart-5",
  sidecar: "bg-chart-4",
  other: "bg-muted-foreground/25",
  wait: "bg-chart-3",
};

export type TraceScope = "self" | "total";

function SemanticKindIcon({
  className,
  kind,
  toolName,
}: {
  readonly className?: string;
  readonly kind: string;
  readonly toolName?: string;
}): React.ReactElement {
  const shared = { "aria-hidden": true as const, className };
  switch (kind) {
    case "run":
    case "turn": {
      return <ActivityIcon {...shared} />;
    }
    case "llm": {
      return <SparklesIcon {...shared} />;
    }
    case "llm.retry": {
      return <StepIcon className={className} name="retry" />;
    }
    case "tool":
    case "tool.exec": {
      return (
        <StepIcon
          className={className}
          name={stepIconForTool(toolName ?? "")}
        />
      );
    }
    case "hook.pre":
    case "hook.post": {
      return <PlugIcon {...shared} />;
    }
    case "approval.judge": {
      return <ShieldQuestionIcon {...shared} />;
    }
    case "approval.wait": {
      return <ClockIcon {...shared} />;
    }
    case "activity.subagent": {
      return <StepIcon className={className} name="subagent" />;
    }
    case "activity.job": {
      return <StepIcon className={className} name="jobs" />;
    }
    case "activity.timer": {
      return <LoaderCircleIcon {...shared} />;
    }
    case "sidecar.title": {
      return <StepIcon className={className} name="note" />;
    }
    case "sidecar.run_progress": {
      return <GaugeIcon {...shared} />;
    }
    case "sidecar.compaction": {
      return <StepIcon className={className} name="compact" />;
    }
    case "sidecar.dreaming": {
      return <LayersIcon {...shared} />;
    }
    default: {
      return <ActivityIcon {...shared} />;
    }
  }
}

function isModelCallKind(kind: string): boolean {
  return kind === "llm" || kind === "llm.retry";
}

function isModelBadgeKind(kind: string): boolean {
  return kind === "approval.judge" || kind.startsWith("sidecar.");
}

export function KindIcon({
  className,
  kind,
  modelId,
  toolName,
}: {
  readonly className?: string;
  readonly kind: string;
  readonly modelId?: string;
  readonly toolName?: string;
}): React.ReactElement {
  const model = modelId?.trim();
  if (model !== undefined && model !== "") {
    if (isModelCallKind(kind)) {
      return <ModelLogo className="size-4" model={model} />;
    }
    if (isModelBadgeKind(kind)) {
      return (
        <span className="relative inline-flex size-5 shrink-0 items-center justify-center">
          <ModelLogo className="size-4" model={model} />
          <span
            aria-hidden="true"
            className="absolute right-0 bottom-0 flex size-2.5 items-center justify-center rounded-full bg-background text-muted-foreground ring-1 ring-border [&_svg]:size-2"
          >
            <SemanticKindIcon kind={kind} toolName={toolName} />
          </span>
        </span>
      );
    }
  }

  return (
    <SemanticKindIcon className={className} kind={kind} toolName={toolName} />
  );
}

export function TraceScopeSwitch({
  onScopeChange,
  scope,
}: {
  readonly onScopeChange: (scope: TraceScope) => void;
  readonly scope: TraceScope;
}) {
  const { t } = useTranslation();

  return (
    <SegmentedControl
      aria-label={t("trace.scope.label")}
      onValueChange={(next) => {
        if (next === "self" || next === "total") {
          onScopeChange(next);
        }
      }}
      size="sm"
      value={scope}
    >
      <SegmentedControlItem value="self">
        {t("trace.scope.self")}
      </SegmentedControlItem>
      <SegmentedControlItem value="total">
        {t("trace.scope.total")}
      </SegmentedControlItem>
    </SegmentedControl>
  );
}

export function TraceLedger({
  className,
  summary,
}: {
  readonly className?: string;
  readonly summary: TraceScopeSummary;
}) {
  const { t } = useTranslation();
  const totalMs = Math.max(
    1,
    summary.segments.reduce((acc, seg) => acc + seg.ms, 0)
  );

  return (
    <div className={className}>
      <div
        aria-hidden="true"
        className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-muted"
      >
        {summary.segments.map((segment) => (
          <span
            className={cn(
              "h-full first:rounded-l-full last:rounded-r-full",
              TONE_FILL[segment.tone]
            )}
            key={segment.key}
            style={{ width: `${(segment.ms / totalMs) * 100}%` }}
          />
        ))}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-2.5 gap-y-0.5 text-xs leading-4 text-muted-foreground">
        {summary.segments.map((segment) => (
          <span
            className="inline-flex items-center gap-1 whitespace-nowrap"
            key={segment.key}
          >
            <span
              aria-hidden="true"
              className={cn("size-1.5 rounded-xs", TONE_FILL[segment.tone])}
            />
            <span>{t(`trace.segments.${segment.key}`)}</span>
            <span className="font-mono tabular-nums text-foreground">
              {formatDuration(segment.ms)}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

export function TraceTokenStrip({
  children,
  className,
  summary,
}: {
  readonly children?: React.ReactNode;
  readonly className?: string;
  readonly summary: TraceScopeSummary;
}) {
  const { t } = useTranslation();

  return (
    <div className={className}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs leading-4 text-muted-foreground">
        <span className="font-medium whitespace-nowrap text-foreground">
          {t("trace.tokens.title")}{" "}
          <span className="ml-0.5 font-mono text-xs tabular-nums text-muted-foreground">
            {formatTokens(summary.tokens.total)}
          </span>
        </span>
        {formatTokenEntries(summary.tokens).map((entry) => (
          <span className="whitespace-nowrap" key={entry.key}>
            {t(`trace.tokens.${entry.key}`)}{" "}
            <span className="font-mono text-xs tabular-nums text-foreground">
              {entry.value}
            </span>
          </span>
        ))}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs leading-4 text-muted-foreground">
        <span className="whitespace-nowrap">
          {t("trace.tokens.cacheHit")}{" "}
          <span className="font-mono tabular-nums text-foreground">
            {formatPercent(summary.cacheHitRate)}
          </span>
        </span>
        {summary.avgTtftMs === undefined ? null : (
          <span className="whitespace-nowrap">
            {t("trace.tokens.avgTtft")}{" "}
            <span className="font-mono tabular-nums text-foreground">
              {formatTtft(summary.avgTtftMs)}
            </span>
          </span>
        )}
        {children}
      </div>
    </div>
  );
}

export function TraceQuickFacts({
  className,
  onPick,
  overview,
}: {
  readonly className?: string;
  readonly onPick: (spanId: string) => void;
  readonly overview: TraceOverview;
}) {
  const { t } = useTranslation();
  const [slowest] = overview.slowestTools;
  const [largest] = overview.largestOutputs;

  if (slowest === undefined && largest === undefined) {
    return null;
  }

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xs",
        className
      )}
    >
      {slowest === undefined ? null : (
        <Button
          aria-label={t("trace.quickFacts.slowestAria", {
            duration: formatDuration(slowest.durationMs),
            name: slowest.name,
          })}
          className="h-6 gap-1 rounded-md px-1.5 text-xs font-normal text-muted-foreground hover:text-foreground"
          onClick={() => {
            onPick(slowest.spanId);
          }}
          size="xs"
          type="button"
          variant="ghost"
        >
          <span>{t("trace.quickFacts.slowest")}</span>
          <span className="font-mono tabular-nums text-foreground">
            {formatDuration(slowest.durationMs)}
          </span>
        </Button>
      )}
      {largest === undefined || largest.outputBytes === undefined ? null : (
        <Button
          aria-label={t("trace.quickFacts.largestAria", {
            bytes: formatBytes(largest.outputBytes),
            name: largest.name,
          })}
          className="h-6 gap-1 rounded-md px-1.5 text-xs font-normal text-muted-foreground hover:text-foreground"
          onClick={() => {
            onPick(largest.spanId);
          }}
          size="xs"
          type="button"
          variant="ghost"
        >
          <span>{t("trace.quickFacts.largest")}</span>
          <span className="font-mono tabular-nums text-foreground">
            {formatBytes(largest.outputBytes)}
          </span>
        </Button>
      )}
    </div>
  );
}

export function TraceSearch({
  className,
  onChange,
  value,
}: {
  readonly className?: string;
  readonly onChange: (value: string) => void;
  readonly value: string;
}) {
  const { t } = useTranslation();

  return (
    <InputGroup className={cn("min-w-0", className)}>
      <InputGroupAddon>
        <SearchIcon className="size-3.5" />
      </InputGroupAddon>
      <InputGroupInput
        aria-label={t("trace.search.placeholder")}
        onChange={(event) => {
          onChange(event.currentTarget.value);
        }}
        placeholder={t("trace.search.placeholder")}
        value={value}
      />
    </InputGroup>
  );
}

export function TraceEmptyState({ onClear }: { readonly onClear: () => void }) {
  const { t } = useTranslation();

  return (
    <Empty className="min-h-40 gap-2 border-0 p-4">
      <EmptyHeader>
        <EmptyTitle className="font-normal text-muted-foreground text-xs">
          {t("trace.empty.filtered")}
        </EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={onClear} size="xs" type="button" variant="outline">
          {t("trace.empty.clearFilters")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

export function Metric({
  label,
  mono = false,
  tone,
  value,
}: {
  readonly label: string;
  readonly mono?: boolean;
  readonly tone?: "wait" | "error";
  readonly value: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs leading-4 text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "mt-0.5 break-words text-xs leading-4 tabular-nums",
          mono && "font-mono",
          tone === "wait" && "text-warning",
          tone === "error" && "text-destructive"
        )}
      >
        {value}
      </dd>
    </div>
  );
}

export function SpanTokens({ span }: { readonly span: TraceSpanRecord }) {
  const { t } = useTranslation();
  const tokens: TraceScopeSummary["tokens"] = {
    input: span.inputTokens,
    output: span.outputTokens,
    cacheRead: span.cacheReadTokens,
    cacheWrite: span.cacheWriteTokens,
    reasoning: span.reasoningTokens,
    total: span.totalTokens,
  };
  const denominator = Math.max(tokens.input, tokens.cacheRead);
  const hitRate =
    denominator > 0 && tokens.cacheRead > 0
      ? Math.min(1, tokens.cacheRead / denominator)
      : 0;

  return (
    <section
      aria-label={t("trace.tokens.title")}
      className="rounded-lg border border-border bg-muted/30 p-2.5"
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium">{t("trace.tokens.title")}</span>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {formatExactTokens(tokens.total)}
        </span>
      </div>
      <dl className="mt-2 grid grid-cols-3 gap-x-3 gap-y-1.5">
        {formatTokenEntries(tokens).map((entry) => (
          <Metric
            key={entry.key}
            label={t(`trace.tokens.${entry.key}`)}
            mono
            value={entry.value}
          />
        ))}
      </dl>
      <div className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
        <span>{t("trace.tokens.cacheHit")}</span>
        <span className="font-mono tabular-nums text-foreground">
          {formatPercent(hitRate)}
        </span>
      </div>
    </section>
  );
}

export function SpanStages({ node }: { readonly node: TraceSpanNode }) {
  const { t } = useTranslation();
  if (node.children.length === 0) {
    return null;
  }

  return (
    <section aria-label={t("trace.detail.stages")}>
      <h4 className="text-xs font-medium">{t("trace.detail.stages")}</h4>
      <div className="mt-1.5 flex flex-col gap-1">
        {node.children.map((child) => (
          <div
            className="flex min-w-0 items-center gap-2 text-xs"
            data-category={spanCategory(child.span)}
            key={child.id}
          >
            <span
              aria-hidden="true"
              className="trace-stage-dot size-1.5 shrink-0 rounded-full"
            />
            <span className="min-w-0 flex-1 truncate font-mono">
              {spanLabel(child.span, t("trace.kinds.llmRetry"))}
            </span>
            {child.span.totalTokens > 0 ? (
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {t("trace.units.tokens", {
                  value: formatTokens(child.span.totalTokens),
                })}
              </span>
            ) : null}
            <span className="w-14 shrink-0 text-right tabular-nums text-muted-foreground">
              {formatDuration(child.span.durationMs)}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

export function CodePanel({
  destructive = false,
  maxHeightClass,
  title,
  trail,
  value,
}: {
  readonly destructive?: boolean;
  readonly maxHeightClass?: string;
  readonly title: string;
  readonly trail?: string;
  readonly value: string;
}) {
  return (
    <CodeBlock
      className="min-w-0"
      variant={destructive ? "destructive" : "default"}
    >
      <CodeBlockHeader className="border-b border-border">
        <CodeBlockTitle>{title}</CodeBlockTitle>
        {trail === undefined ? null : (
          <span className="shrink-0 text-xs font-normal tracking-normal text-muted-foreground normal-case">
            {trail}
          </span>
        )}
        <CodeBlockActions>
          <CodeBlockCopyButton value={value} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent
        className="px-3 py-2.5 text-xs leading-4"
        viewportClassName={maxHeightClass}
      >
        {value}
      </CodeBlockContent>
    </CodeBlock>
  );
}

function PromptSectionRow({
  section,
}: {
  readonly section: TracePromptSectionDetail;
}) {
  return (
    <Collapsible className="trace-prompt-section border-b border-border last:border-b-0">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent focus-visible:bg-accent">
        <ChevronRightIcon
          aria-hidden="true"
          className="trace-prompt-chevron size-3 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1 truncate font-mono">{section.id}</span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          p{section.priority}
        </span>
        {section.bytes > 0 ? (
          <span className="w-12 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
            {formatBytes(section.bytes)}
          </span>
        ) : null}
      </CollapsibleTrigger>
      {section.content === undefined ? null : (
        <CollapsibleContent>
          <CodeBlock className="mt-0 rounded-none border-0 border-t border-border bg-muted/40">
            <CodeBlockContent
              className="px-2.5 py-2 text-xs leading-4"
              viewportClassName="max-h-44"
              wrap
            >
              {section.content}
            </CodeBlockContent>
          </CodeBlock>
        </CollapsibleContent>
      )}
    </Collapsible>
  );
}

export function PromptBlock({
  request,
  requestDigest,
}: {
  readonly request: NonNullable<TraceSpanDetail["request"]>;
  readonly requestDigest?: string;
}) {
  const { t } = useTranslation();
  const messageCount = request.summary?.messageCount;
  const sectionCount =
    request.summary?.sectionCount ?? request.promptSections.length;
  const toolCount =
    request.summary?.toolCount ?? request.toolNames?.length ?? 0;

  return (
    <section
      aria-label={t("trace.detail.prompt")}
      className="flex flex-col gap-2"
    >
      <div className="flex min-w-0 items-center gap-2">
        <h4 className="shrink-0 text-xs font-medium">
          {t("trace.detail.prompt")}
        </h4>
        <Badge className="h-4 px-1.5 text-xs font-normal" variant="secondary">
          {t("trace.detail.deduped")}
        </Badge>
        {requestDigest === undefined ? null : (
          <span className="ml-auto min-w-0 truncate font-mono text-xs text-muted-foreground">
            {requestDigest.slice(0, 12)}
          </span>
        )}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
        {messageCount === undefined ? null : (
          <span>{t("trace.detail.messages", { count: messageCount })}</span>
        )}
        <span>{t("trace.detail.sections", { count: sectionCount })}</span>
        <span>{t("trace.detail.toolsCount", { count: toolCount })}</span>
        <span>{formatBytes(request.promptBytes)}</span>
      </div>
      {request.promptSections.length > 0 ? (
        <div className="overflow-hidden rounded-lg border border-border">
          {request.promptSections.map((section) => (
            <PromptSectionRow key={section.id} section={section} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

export function SpanTiming({ span }: { readonly span: TraceSpanRecord }) {
  const { t } = useTranslation();
  const modelLabel =
    span.modelId !== undefined &&
    span.modelId !== spanLabel(span, t("trace.kinds.llmRetry"))
      ? span.modelId
      : undefined;
  const retryDelayMs =
    typeof span.attrs?.retryDelayMs === "number"
      ? span.attrs.retryDelayMs
      : undefined;
  const decision =
    typeof span.attrs?.decision === "string" ? span.attrs.decision : undefined;

  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
      <Metric
        label={t("trace.detail.started")}
        mono
        value={formatClock(span.startedAt)}
      />
      <Metric
        label={t("trace.detail.duration")}
        value={formatDuration(span.durationMs)}
      />
      {span.waitMs > 0 ? (
        <Metric
          label={t("trace.detail.wait")}
          tone="wait"
          value={formatDuration(span.waitMs)}
        />
      ) : null}
      {span.ttftMs === undefined ? null : (
        <Metric
          label={t("trace.detail.ttft")}
          value={formatTtft(span.ttftMs)}
        />
      )}
      {span.tpotMs === undefined ? null : (
        <Metric
          label={t("trace.detail.tpot")}
          value={t("trace.units.msPerToken", {
            value: span.tpotMs.toFixed(1),
          })}
        />
      )}
      {retryDelayMs === undefined ? null : (
        <Metric
          label={t("trace.detail.retryDelay")}
          tone="error"
          value={formatDuration(retryDelayMs)}
        />
      )}
      {span.inputBytes === undefined ? null : (
        <Metric
          label={t("trace.detail.inputSize")}
          value={formatBytes(span.inputBytes)}
        />
      )}
      {span.outputBytes === undefined ? null : (
        <Metric
          label={t("trace.detail.outputSize")}
          value={formatBytes(span.outputBytes)}
        />
      )}
      {modelLabel === undefined ? null : (
        <Metric label={t("trace.detail.model")} mono value={modelLabel} />
      )}
      {decision === undefined ? null : (
        <Metric label={t("trace.detail.decision")} value={decision} />
      )}
    </dl>
  );
}
