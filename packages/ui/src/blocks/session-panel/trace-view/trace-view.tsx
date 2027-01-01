import { useQuery } from "@tanstack/react-query";
import {
  Resizable,
  ResizableHandle,
  ResizablePanel,
} from "@ui-sdk/react/resizable";
import {
  createWaterfallController,
  visibleWaterfallRows,
  Waterfall,
  WaterfallAxis,
  WaterfallBar,
  WaterfallColumnHeader,
  WaterfallHeaderRow,
  WaterfallIndicator,
  WaterfallRow,
  WaterfallRowHeader,
  WaterfallTick,
} from "@ui-sdk/react/waterfall";
import type {
  TraceOverview,
  TraceSpanDetail,
  TraceSpanRecord,
} from "@workspace/agent-client";
import { Empty, EmptyHeader, EmptyTitle } from "@workspace/ui/components/empty";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTransparentTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Spinner } from "@workspace/ui/components/spinner";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CircleXIcon,
  ClockIcon,
  CoinsIcon,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import {
  buildAxisTicks,
  formatAxisTime,
  formatDuration,
  formatTokens,
} from "./trace-format";
import { TraceInspector } from "./trace-inspector";
import {
  KindIcon,
  TraceEmptyState,
  TraceLedger,
  TraceQuickFacts,
  TraceScopeSwitch,
  TraceSearch,
  TraceTokenStrip,
} from "./trace-parts";
import type { TraceScope } from "./trace-parts";
import {
  buildSpanForest,
  buildTraceTimeScale,
  collectBranchIds,
  collectDefaultExpanded,
  computeFilterCounts,
  findSpanNode,
  flattenForest,
  isErrorSpan,
  querySpanForest,
  resolveFocusSpanId,
  spanCategory,
  spanLabel,
  toWaterfallData,
  TRACE_KIND_FILTERS,
  TRACE_SORT_MODES,
} from "./trace-tree";
import type { TraceKindFilter, TraceSortMode } from "./trace-tree";

import "./trace-view.css";

const SPLIT_MIN_WIDTH = 680;
const MIN_AXIS_TICK_GAP = 0.12;

function useElementWidth<T extends HTMLElement>(): readonly [
  React.RefObject<T | null>,
  number,
] {
  const ref = React.useRef<T>(null);
  const [width, setWidth] = React.useState(0);

  React.useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }

    setWidth(element.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const [entry] = entries;
      if (entry !== undefined) {
        setWidth(entry.contentRect.width);
      }
    });
    observer.observe(element);

    return () => {
      observer.disconnect();
    };
  }, []);

  return [ref, width] as const;
}

export type TraceWorkbenchProps = {
  readonly overview: TraceOverview;
  readonly spans: readonly TraceSpanRecord[];
  readonly selectedDetail?: TraceSpanDetail;
  readonly detailLoading?: boolean;
  readonly focusSpanId?: string;
  readonly focusTurnId?: string;
  readonly onFocusConsumed?: () => void;
  readonly onSelectedSpanChange?: (span: TraceSpanRecord | null) => void;
};

/**
 * Pure presentation workbench for one session Trace.
 *
 * Keeps data fetching outside so stories and unit tests can mount it with
 * deterministic overview, spans, and span details.
 */
export function TraceWorkbench({
  detailLoading = false,
  focusSpanId,
  focusTurnId,
  onFocusConsumed,
  onSelectedSpanChange,
  overview,
  selectedDetail,
  spans,
}: TraceWorkbenchProps) {
  const { i18n, t } = useTranslation();
  const [scope, setScope] = React.useState<TraceScope>("total");
  const [filter, setFilter] = React.useState<TraceKindFilter>("all");
  const [query, setQuery] = React.useState("");
  const [sort, setSort] = React.useState<TraceSortMode>("timeline");
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = React.useState(false);
  const [pendingRevealId, setPendingRevealId] = React.useState<string | null>(
    null
  );
  const [waterfallController] = React.useState(createWaterfallController);
  const [containerRef, width] = useElementWidth<HTMLDivElement>();
  const wide = width >= SPLIT_MIN_WIDTH;

  const {
    axisDurationMs: actualAxisDurationMs,
    baseStartedAt,
    roots,
  } = React.useMemo(() => buildSpanForest(spans), [spans]);
  const timeScale = React.useMemo(
    () => buildTraceTimeScale(spans, baseStartedAt, actualAxisDurationMs),
    [actualAxisDurationMs, baseStartedAt, spans]
  );
  const axisTicks = React.useMemo(() => {
    const minGap = timeScale.displayDurationMs * MIN_AXIS_TICK_GAP;
    const ticks: { actualMs: number; displayMs: number }[] = [];

    for (const actualMs of buildAxisTicks(actualAxisDurationMs, 4)) {
      const displayMs = timeScale.toDisplayMs(actualMs);
      const previous = ticks.at(-1);
      if (previous === undefined || displayMs - previous.displayMs >= minGap) {
        ticks.push({ actualMs, displayMs });
      }
    }

    return ticks;
  }, [actualAxisDurationMs, timeScale]);
  const compressedGapMarks = React.useMemo(
    () =>
      timeScale.compressedIdle.map((interval) => ({
        key: `${interval.startMs}-${interval.endMs}`,
        left: (interval.displayStartMs / timeScale.displayDurationMs) * 100,
        width: (interval.displayDurationMs / timeScale.displayDurationMs) * 100,
      })),
    [timeScale]
  );
  const defaultExpanded = React.useMemo(
    () => collectDefaultExpanded(roots),
    [roots]
  );
  const [expanded, setExpanded] = React.useState<string[]>(defaultExpanded);
  const initializedExpanded = React.useRef(false);
  const filterActive = filter !== "all" || query.trim() !== "";
  const wasFilterActive = React.useRef(false);
  const savedExpanded = React.useRef<string[] | null>(null);
  const expandedRef = React.useRef(expanded);
  expandedRef.current = expanded;

  React.useEffect(() => {
    if (!initializedExpanded.current && defaultExpanded.length > 0) {
      initializedExpanded.current = true;
      setExpanded(defaultExpanded);
    }
  }, [defaultExpanded]);

  const filterCounts = React.useMemo(() => computeFilterCounts(roots), [roots]);
  const tree = React.useMemo(
    () => querySpanForest(roots, filter, query, sort),
    [filter, query, roots, sort]
  );
  const flat = React.useMemo(() => flattenForest(tree), [tree]);
  const nodesById = React.useMemo(
    () => new Map(flat.map(({ node }) => [node.id, node])),
    [flat]
  );
  const retryLabel = t("trace.kinds.llmRetry");
  const waterfallItems = React.useMemo(
    () => toWaterfallData(tree, retryLabel, timeScale.toDisplayMs),
    [retryLabel, timeScale.toDisplayMs, tree]
  );
  const waterfallRows = React.useMemo(
    () => visibleWaterfallRows(waterfallItems, expanded),
    [expanded, waterfallItems]
  );

  React.useEffect(() => {
    if (filterActive) {
      if (!wasFilterActive.current) {
        savedExpanded.current = expandedRef.current;
      }
      setExpanded(collectBranchIds(tree));
    } else if (wasFilterActive.current) {
      setExpanded(savedExpanded.current ?? defaultExpanded);
      savedExpanded.current = null;
    }
    wasFilterActive.current = filterActive;
  }, [defaultExpanded, filterActive, tree]);

  // Honor external jump requests (`TurnUsagePopover` -> `View in Trace`).
  React.useEffect(() => {
    if (focusSpanId === undefined && focusTurnId === undefined) {
      return;
    }
    const target = resolveFocusSpanId(roots, { focusSpanId, focusTurnId });
    if (target === null) {
      return;
    }
    setFilter("all");
    setQuery("");
    setSelectedId(target);
    setInspectorOpen(true);
    setPendingRevealId(target);
    onFocusConsumed?.();
  }, [focusSpanId, focusTurnId, onFocusConsumed, roots]);

  React.useEffect(() => {
    if (pendingRevealId === null) {
      return;
    }
    if (!nodesById.has(pendingRevealId)) {
      return;
    }
    waterfallController.reveal(pendingRevealId);
    setPendingRevealId(null);
  }, [nodesById, pendingRevealId, waterfallController]);

  const selectedNode = React.useMemo(
    () => findSpanNode(roots, selectedId),
    [roots, selectedId]
  );

  React.useEffect(() => {
    onSelectedSpanChange?.(selectedNode?.span ?? null);
  }, [onSelectedSpanChange, selectedNode]);

  const pickSpan = (id: string): void => {
    setFilter("all");
    setQuery("");
    setSelectedId(id);
    setInspectorOpen(true);
    setPendingRevealId(id);
  };

  const selectSpan = (next: string | null | undefined): void => {
    const value = typeof next === "string" ? next : null;
    setSelectedId(value);
    if (value !== null) {
      setInspectorOpen(true);
    }
  };

  const closeSelectedSpan = (
    id: string,
    event: React.MouseEvent<HTMLElement>
  ): void => {
    if (selectedId !== id || !inspectorOpen) {
      return;
    }
    if (
      event.target instanceof Element &&
      event.target.closest('[data-slot="waterfall-indicator"]') !== null
    ) {
      return;
    }
    setInspectorOpen(false);
    setSelectedId(null);
  };

  const closeInspector = (): void => {
    setInspectorOpen(false);
    setSelectedId(null);
  };

  const clearFilters = (): void => {
    setFilter("all");
    setQuery("");
  };

  const summary = scope === "self" ? overview.self : overview.total;
  const totalSpans = spans.length;
  const failedSpans = spans.filter((span) => isErrorSpan(span)).length;
  const sortItems = React.useMemo(
    () =>
      TRACE_SORT_MODES.map((value) => ({
        value,
        label: t(`trace.sort.${value}`),
      })),
    [t]
  );

  const scopeNumbers = (
    <div className="ml-auto flex items-baseline gap-3 whitespace-nowrap">
      <span className="flex items-baseline gap-1">
        <span className="text-base leading-none font-semibold tabular-nums">
          {formatDuration(summary.activeDurationMs)}
        </span>
        <span className="text-xs text-muted-foreground">
          {t("trace.ledger.ai")}
        </span>
      </span>
      {summary.waitTimeMs > 0 ? (
        <span className="flex items-baseline gap-1">
          <span className="text-xs tabular-nums text-muted-foreground">
            {formatDuration(summary.waitTimeMs)}
          </span>
          <span className="text-xs text-muted-foreground">
            {t("trace.ledger.wait")}
          </span>
        </span>
      ) : null}
      <span className="flex items-baseline gap-1">
        <span className="text-xs tabular-nums text-muted-foreground">
          {formatDuration(summary.wallDurationMs)}
        </span>
        <span className="text-xs text-muted-foreground">
          {t("trace.ledger.wall")}
        </span>
      </span>
    </div>
  );

  const filterTray = (
    <div
      className={cn(
        "no-scrollbar min-w-0 overflow-x-auto",
        wide ? "flex-1" : "w-full"
      )}
    >
      <SegmentedControl<TraceKindFilter>
        aria-label={t("trace.filters.ariaLabel")}
        className="w-max"
        onValueChange={(next) => {
          if (next !== null) {
            setFilter(next);
          }
        }}
        value={filter}
      >
        {TRACE_KIND_FILTERS.map((kind) => (
          <SegmentedControlItem className="font-normal" key={kind} value={kind}>
            {t(`trace.filters.${kind}`)}
            <span className="text-muted-foreground text-xs tabular-nums">
              {filterCounts[kind]}
            </span>
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </div>
  );

  const sortSelect = (
    <Select
      items={sortItems}
      onValueChange={(next) => {
        if (next !== null) {
          setSort(next);
        }
      }}
      value={sort}
    >
      <SelectTransparentTrigger
        aria-label={t("trace.sort.ariaLabel")}
        className="inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <SelectValue />
        <ChevronDownIcon aria-hidden="true" className="size-3.5" />
      </SelectTransparentTrigger>
      <SelectContent>
        {sortItems.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  const treePane = (
    <div className="flex h-full min-h-0 flex-col">
      <ScrollArea className="min-h-0 flex-1" viewportClassName="scroll-fade">
        <div className="trace-waterfall py-1" data-trace-waterfall>
          <Waterfall
            aria-label={t("trace.waterfall.ariaLabel")}
            controller={waterfallController}
            expanded={expanded}
            format={formatAxisTime}
            getBarLabel={(item) => {
              const node = nodesById.get(item.value);
              if (node === undefined) {
                return item.label;
              }

              return t("trace.waterfall.barLabel", {
                duration: formatDuration(node.span.durationMs),
                label: item.label,
                start: formatAxisTime(node.startOffsetMs),
              });
            }}
            items={waterfallItems}
            locale={i18n.language}
            onExpandedChange={setExpanded}
            onValueChange={selectSpan}
            range={[0, timeScale.displayDurationMs]}
            value={selectedId}
          >
            <WaterfallHeaderRow>
              <WaterfallColumnHeader className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0">
                  {t("trace.waterfall.spanColumn")}
                </span>
                <div className="ml-auto flex items-center gap-1">
                  {sortSelect}
                  <span className="w-14 text-right">
                    {t("trace.waterfall.durationColumn")}
                  </span>
                </div>
              </WaterfallColumnHeader>
              <WaterfallColumnHeader aria-label={t("trace.waterfall.timeline")}>
                <WaterfallAxis maxTicks={4}>
                  {() =>
                    axisTicks.map((tick) => (
                      <WaterfallTick key={tick.actualMs} time={tick.displayMs}>
                        {formatAxisTime(tick.actualMs)}
                      </WaterfallTick>
                    ))
                  }
                </WaterfallAxis>
              </WaterfallColumnHeader>
            </WaterfallHeaderRow>
            {waterfallRows.map(({ item }) => {
              const node = nodesById.get(item.value);
              if (node === undefined) {
                return null;
              }
              const { span } = node;
              const compressed = timeScale.compressedWaitIds.has(item.value);

              return (
                <WaterfallRow
                  data-category={spanCategory(span)}
                  data-compressed={compressed ? "true" : undefined}
                  data-kind={span.kind}
                  data-status={span.status}
                  key={item.value}
                  onClick={(event) => closeSelectedSpan(item.value, event)}
                  value={item.value}
                >
                  <WaterfallRowHeader className="h-8">
                    {item.children !== undefined ? (
                      <WaterfallIndicator>
                        <ChevronRightIcon
                          aria-hidden="true"
                          className="trace-waterfall-chevron size-3"
                        />
                      </WaterfallIndicator>
                    ) : (
                      <span
                        aria-hidden="true"
                        className="trace-waterfall-indicator-spacer"
                      />
                    )}
                    <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
                      <KindIcon
                        className="size-3"
                        kind={span.kind}
                        modelId={span.modelId}
                        toolName={span.name}
                      />
                    </span>
                    <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden">
                      <span
                        className={cn(
                          "min-w-0 shrink truncate font-mono font-medium",
                          isErrorSpan(span) && "text-destructive"
                        )}
                      >
                        {spanLabel(span, retryLabel)}
                      </span>
                      {span.status === "running" ? (
                        <span
                          aria-hidden="true"
                          className="trace-live-dot size-1.5 shrink-0 self-center rounded-full bg-chart-2"
                        />
                      ) : null}
                      {span.summary === undefined ? null : (
                        <span
                          className={cn(
                            "min-w-0 flex-1 truncate text-muted-foreground",
                            (span.kind === "tool" ||
                              span.kind === "tool.exec") &&
                              "font-mono"
                          )}
                        >
                          {span.summary}
                        </span>
                      )}
                    </span>
                    <span
                      className={cn(
                        "ml-1 shrink-0 font-mono text-xs tabular-nums text-muted-foreground",
                        isErrorSpan(span) && "text-destructive"
                      )}
                    >
                      {formatDuration(span.durationMs)}
                    </span>
                  </WaterfallRowHeader>
                  <WaterfallBar
                    title={
                      compressed
                        ? t("trace.waterfall.compressedWait")
                        : undefined
                    }
                  >
                    {compressedGapMarks.map((mark) => (
                      <span
                        aria-hidden="true"
                        className="trace-gap-band"
                        key={mark.key}
                        style={{
                          left: `${mark.left}%`,
                          width: `${mark.width}%`,
                        }}
                      />
                    ))}
                  </WaterfallBar>
                </WaterfallRow>
              );
            })}
          </Waterfall>
        </div>
      </ScrollArea>
    </div>
  );

  const inspectorPane = (
    <div
      data-slot="trace-inspector-pane"
      className="flex h-full min-h-0 flex-col bg-background"
    >
      {selectedNode === undefined ? (
        <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
          {t("trace.inspector.selectPrompt")}
        </div>
      ) : (
        <TraceInspector
          detail={
            selectedDetail?.span.spanId === selectedNode.id
              ? selectedDetail
              : undefined
          }
          key={selectedNode.id}
          loading={detailLoading}
          node={selectedNode}
          onClose={closeInspector}
        />
      )}
    </div>
  );

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-part="trace-view"
      ref={containerRef}
    >
      <section
        aria-label={t("trace.summary.ariaLabel")}
        className="shrink-0 border-b border-border px-3 py-2"
      >
        <div className="flex items-center gap-3">
          <TraceScopeSwitch onScopeChange={setScope} scope={scope} />
          {scopeNumbers}
        </div>
        {wide ? (
          <div className="mt-2 grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] gap-x-5">
            <TraceLedger summary={summary} />
            <TraceTokenStrip summary={summary}>
              <TraceQuickFacts onPick={pickSpan} overview={overview} />
            </TraceTokenStrip>
          </div>
        ) : (
          <>
            <TraceLedger className="mt-2" summary={summary} />
            <TraceTokenStrip className="mt-2" summary={summary}>
              <TraceQuickFacts onPick={pickSpan} overview={overview} />
            </TraceTokenStrip>
          </>
        )}
      </section>

      <div className="shrink-0 border-b border-border px-3 py-2">
        {wide ? (
          <div className="flex items-center gap-2">
            {filterTray}
            <TraceSearch
              className="w-[220px] shrink-0"
              onChange={setQuery}
              value={query}
            />
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {filterTray}
            <TraceSearch
              className="min-w-0 flex-1"
              onChange={setQuery}
              value={query}
            />
          </div>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {spans.length === 0 ? (
          <Empty className="min-h-40 border-0 p-4">
            <EmptyHeader>
              <EmptyTitle className="font-normal text-muted-foreground text-xs">
                {t("trace.empty.noSpans")}
              </EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : tree.length === 0 ? (
          <TraceEmptyState onClear={clearFilters} />
        ) : inspectorOpen ? (
          <Resizable
            className="min-h-0 min-w-0 flex-1"
            key={wide ? "wide" : "stacked"}
            orientation={wide ? "horizontal" : "vertical"}
          >
            <ResizablePanel
              defaultSize={wide ? 56 : 46}
              minSize={wide ? 34 : 24}
            >
              {treePane}
            </ResizablePanel>
            <ResizableHandle aria-label={t("trace.inspector.resizeHandle")} />
            <ResizablePanel
              defaultSize={wide ? 44 : 54}
              minSize={wide ? 34 : 30}
            >
              {inspectorPane}
            </ResizablePanel>
          </Resizable>
        ) : (
          treePane
        )}
      </div>

      <footer className="flex h-8 shrink-0 items-center gap-4 border-t border-border px-3 text-xs text-muted-foreground tabular-nums">
        <span>{t("trace.footer.spans", { count: totalSpans })}</span>
        {failedSpans > 0 ? (
          <span className="inline-flex items-center gap-1">
            <CircleXIcon
              aria-hidden="true"
              className="size-3.5 text-destructive"
            />
            {t("trace.footer.failed", { count: failedSpans })}
          </span>
        ) : null}
        <span className="inline-flex items-center gap-1">
          <CoinsIcon aria-hidden="true" className="size-3.5" />
          {t("trace.footer.tokens", {
            tokens: formatTokens(summary.tokens.total),
          })}
        </span>
        <span className="inline-flex items-center gap-1">
          <ClockIcon aria-hidden="true" className="size-3.5" />
          {formatDuration(summary.wallDurationMs)}
        </span>
      </footer>
    </div>
  );
}

export type TraceViewProps = {
  readonly active: boolean;
  readonly isSessionStreaming?: boolean;
  readonly sessionId: string;
  readonly focusSpanId?: string;
  readonly focusTurnId?: string;
  readonly onFocusConsumed?: () => void;
};

/** Live Trace View mounted inside a Session Panel tab. */
export function TraceView({
  active,
  focusSpanId,
  focusTurnId,
  isSessionStreaming = false,
  onFocusConsumed,
  sessionId,
}: TraceViewProps) {
  const { t } = useTranslation();
  const [selectedSpan, setSelectedSpan] =
    React.useState<TraceSpanRecord | null>(null);

  const overviewQuery = useQuery({
    enabled: active && sessionId !== "",
    queryKey: ["traceOverview", sessionId],
    queryFn: async () =>
      await client.session.getTraceOverview({
        sessionId,
        includeSubagents: true,
      }),
    refetchInterval: (queryState) =>
      isSessionStreaming || (queryState.state.data?.activeSpans.length ?? 0) > 0
        ? 1500
        : false,
  });

  const spansQuery = useQuery({
    enabled: active && sessionId !== "",
    queryKey: ["traceSpans", sessionId],
    queryFn: async () =>
      await client.session.queryTraceSpans({
        sessionId,
        includeSubagents: true,
        limit: 300,
      }),
    refetchInterval: () =>
      isSessionStreaming || (overviewQuery.data?.activeSpans.length ?? 0) > 0
        ? 1500
        : false,
  });

  // Trigger one immediate refresh when a live stream settles so final spans appear promptly.
  const wasStreaming = React.useRef(isSessionStreaming);
  React.useEffect(() => {
    if (active && wasStreaming.current && !isSessionStreaming) {
      void overviewQuery.refetch();
      void spansQuery.refetch();
    }
    wasStreaming.current = isSessionStreaming;
  }, [active, isSessionStreaming, overviewQuery, spansQuery]);

  const detailQuery = useQuery({
    enabled: active && sessionId !== "" && selectedSpan !== null,
    queryKey: ["traceSpanDetail", sessionId, selectedSpan?.spanId ?? ""],
    queryFn: async () =>
      await client.session.getTraceSpanDetail({
        sessionId,
        spanId: selectedSpan!.spanId,
        includeRequestBodies:
          selectedSpan!.kind === "llm" || selectedSpan!.kind === "llm.retry",
      }),
  });

  if (overviewQuery.isPending || spansQuery.isPending) {
    return (
      <div
        className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground"
        data-part="trace-view"
      >
        <Spinner className="size-4" />
        <span>{t("trace.loading")}</span>
      </div>
    );
  }

  if (overviewQuery.isError || spansQuery.isError || !overviewQuery.data) {
    return (
      <Empty className="h-full border-0 p-4" data-part="trace-view">
        <EmptyHeader>
          <EmptyTitle className="font-normal text-muted-foreground text-xs">
            {t("trace.empty.unavailable")}
          </EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <TraceWorkbench
      detailLoading={detailQuery.isFetching}
      focusSpanId={focusSpanId}
      focusTurnId={focusTurnId}
      onFocusConsumed={onFocusConsumed}
      onSelectedSpanChange={setSelectedSpan}
      overview={overviewQuery.data}
      selectedDetail={detailQuery.data}
      spans={spansQuery.data?.spans ?? []}
    />
  );
}
