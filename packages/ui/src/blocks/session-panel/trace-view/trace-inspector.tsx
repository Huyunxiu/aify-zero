import type { TraceSpanDetail, TraceSpanStatus } from "@workspace/agent-client";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui/components/tabs";
import { XIcon } from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { formatBytes, formatDuration } from "./trace-format";
import {
  CodePanel,
  KindIcon,
  Metric,
  PromptBlock,
  SpanStages,
  SpanTiming,
  SpanTokens,
} from "./trace-parts";
import { isErrorSpan, spanLabel } from "./trace-tree";
import type { TraceSpanNode } from "./trace-tree";

type InspectorTab = "request" | "response" | "timing" | "retries";

const STATUS_STYLES: Record<TraceSpanStatus, string> = {
  done: "bg-success/10 text-success dark:bg-success/20",
  running: "bg-info/10 text-info dark:bg-info/20",
  error: "bg-destructive/10 text-destructive dark:bg-destructive/20",
  denied: "bg-destructive/10 text-destructive dark:bg-destructive/20",
  canceled: "bg-muted text-muted-foreground",
  interrupted: "bg-warning/10 text-warning dark:bg-warning/20",
};

function kindTranslationKey(kind: string) {
  switch (kind) {
    case "run": {
      return "trace.kinds.run" as const;
    }
    case "turn": {
      return "trace.kinds.turn" as const;
    }
    case "llm": {
      return "trace.kinds.llm" as const;
    }
    case "llm.retry": {
      return "trace.kinds.llmRetry" as const;
    }
    case "tool": {
      return "trace.kinds.tool" as const;
    }
    case "tool.exec": {
      return "trace.kinds.toolExec" as const;
    }
    case "hook.pre": {
      return "trace.kinds.hookPre" as const;
    }
    case "hook.post": {
      return "trace.kinds.hookPost" as const;
    }
    case "approval.judge": {
      return "trace.kinds.approvalJudge" as const;
    }
    case "approval.wait": {
      return "trace.kinds.approvalWait" as const;
    }
    case "activity.subagent": {
      return "trace.kinds.subagent" as const;
    }
    case "activity.job": {
      return "trace.kinds.job" as const;
    }
    case "activity.timer": {
      return "trace.kinds.timer" as const;
    }
    default: {
      return kind.startsWith("sidecar.")
        ? ("trace.kinds.sidecar" as const)
        : ("trace.kinds.span" as const);
    }
  }
}

function formatPayload(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "";
  }
}

function tabsForSpan(
  node: TraceSpanNode,
  detail: TraceSpanDetail | undefined
): InspectorTab[] {
  const { span } = node;
  const tabs: InspectorTab[] = [];
  if (
    detail?.toolInput !== undefined ||
    detail?.request !== undefined ||
    span.kind === "llm" ||
    span.kind === "llm.retry" ||
    span.kind === "tool" ||
    span.kind === "tool.exec"
  ) {
    tabs.push("request");
  }
  if (
    detail?.toolOutput !== undefined ||
    (span.errorText !== undefined && span.kind !== "llm.retry") ||
    span.kind === "tool" ||
    span.kind === "tool.exec"
  ) {
    tabs.push("response");
  }
  tabs.push("timing");
  if (
    span.kind === "llm.retry" ||
    typeof span.attrs?.retryDelayMs === "number"
  ) {
    tabs.push("retries");
  }
  return tabs;
}

function defaultTab(
  node: TraceSpanNode,
  tabs: readonly InspectorTab[]
): InspectorTab {
  if (node.span.kind === "llm.retry" && tabs.includes("retries")) {
    return "retries";
  }
  if (tabs.includes("request")) {
    return "request";
  }
  return "timing";
}

function InspectorStatus({ status }: { readonly status: TraceSpanStatus }) {
  const { t } = useTranslation();

  return (
    <Badge
      className={cn(
        "h-6 shrink-0 gap-1 px-2 font-medium",
        STATUS_STYLES[status]
      )}
      variant="secondary"
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 rounded-full bg-current",
          status === "running" && "trace-live-dot"
        )}
      />
      {t(`trace.status.${status}`)}
    </Badge>
  );
}

function InspectorHeader({
  node,
  onClose,
}: {
  readonly node: TraceSpanNode;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const { span } = node;

  return (
    <header className="flex shrink-0 items-start gap-2.5 px-3 pt-3 pb-2.5">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground shadow-2xs">
        <KindIcon
          className="size-4"
          kind={span.kind}
          modelId={span.modelId}
          toolName={span.name}
        />
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <h3
            className={cn(
              "min-w-0 flex-1 truncate font-mono text-sm leading-5 font-medium",
              isErrorSpan(span) && "text-destructive"
            )}
          >
            {spanLabel(span, t("trace.kinds.llmRetry"))}
          </h3>
          <div className="flex shrink-0 items-center gap-1">
            <InspectorStatus status={span.status} />
            <Button
              aria-label={t("trace.inspector.close")}
              className="size-7 text-muted-foreground"
              onClick={onClose}
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <XIcon aria-hidden="true" className="size-3.5" />
            </Button>
          </div>
        </div>
        {span.summary === undefined ? null : (
          <p
            className={cn(
              "mt-0.5 line-clamp-2 break-words text-xs leading-5 text-muted-foreground",
              (span.kind === "tool" || span.kind === "tool.exec") && "font-mono"
            )}
            title={span.summary}
          >
            {span.summary}
          </p>
        )}
        <p className="mt-0.5 text-xs leading-5 text-muted-foreground tabular-nums">
          {t(kindTranslationKey(span.kind))} · {formatDuration(span.durationMs)}
        </p>
      </div>
    </header>
  );
}

function TabContent({
  detail,
  loading,
  node,
  tab,
}: {
  readonly detail: TraceSpanDetail | undefined;
  readonly loading: boolean;
  readonly node: TraceSpanNode;
  readonly tab: InspectorTab;
}) {
  const { t } = useTranslation();
  const { span } = node;

  if (tab === "request") {
    if (loading && detail === undefined) {
      return (
        <div className="py-4 text-xs text-muted-foreground">
          {t("trace.inspector.loading")}
        </div>
      );
    }

    const hasInput = detail?.toolInput !== undefined;
    const hasRequest = detail?.request !== undefined;

    if (!hasInput && !hasRequest) {
      return (
        <div className="py-4 text-xs text-muted-foreground">
          {t("trace.inspector.noRequest")}
        </div>
      );
    }

    return (
      <div className="flex flex-col gap-3">
        {hasInput ? (
          <CodePanel
            title={t("trace.detail.input")}
            value={formatPayload(detail.toolInput)}
          />
        ) : null}
        {hasRequest && detail.request !== undefined ? (
          <PromptBlock
            request={detail.request}
            requestDigest={span.requestDigest}
          />
        ) : null}
      </div>
    );
  }

  if (tab === "response") {
    if (loading && detail === undefined && span.errorText === undefined) {
      return (
        <div className="py-4 text-xs text-muted-foreground">
          {t("trace.inspector.loading")}
        </div>
      );
    }

    const hasOutput = detail?.toolOutput !== undefined;
    const hasError = span.errorText !== undefined;

    if (!hasOutput && !hasError) {
      return (
        <div className="py-4 text-xs text-muted-foreground">
          {t("trace.inspector.noResponse")}
        </div>
      );
    }

    const trail =
      span.status === "running"
        ? t("trace.detail.live")
        : detail?.toolOutputTruncated === true
          ? detail.toolOutputBytes === undefined
            ? t("trace.detail.preview")
            : `${t("trace.detail.preview")} · ${formatBytes(detail.toolOutputBytes)}`
          : undefined;

    return (
      <div className="flex flex-col gap-3">
        {hasError ? (
          <CodePanel
            destructive
            title={t("trace.detail.error")}
            value={
              span.errorCode === undefined
                ? span.errorText!
                : `${span.errorCode} ${span.errorText!}`
            }
          />
        ) : null}
        {hasOutput ? (
          <CodePanel
            maxHeightClass="max-h-72"
            title={t("trace.detail.output")}
            trail={trail}
            value={formatPayload(detail.toolOutput)}
          />
        ) : null}
      </div>
    );
  }

  if (tab === "retries") {
    const retryDelayMs =
      typeof span.attrs?.retryDelayMs === "number"
        ? span.attrs.retryDelayMs
        : undefined;
    const retryIndex =
      typeof span.attrs?.retryIndex === "number"
        ? span.attrs.retryIndex
        : undefined;
    const retryReason =
      typeof span.attrs?.retryReason === "string"
        ? span.attrs.retryReason
        : undefined;

    return (
      <div className="flex flex-col gap-3">
        {span.errorText !== undefined || retryReason !== undefined ? (
          <CodePanel
            destructive
            title={t("trace.detail.error")}
            value={
              span.errorText === undefined
                ? (retryReason ?? "")
                : span.errorCode === undefined
                  ? span.errorText
                  : `${span.errorCode} ${span.errorText}`
            }
          />
        ) : null}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
          {retryIndex === undefined ? null : (
            <Metric
              label={t("trace.detail.retryAttempt")}
              value={`#${retryIndex}`}
            />
          )}
          {retryDelayMs === undefined ? null : (
            <Metric
              label={t("trace.detail.retryDelay")}
              tone="error"
              value={formatDuration(retryDelayMs)}
            />
          )}
          {span.errorCode === undefined ? null : (
            <Metric label={t("trace.detail.error")} value={span.errorCode} />
          )}
        </dl>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <SpanTiming span={span} />
      {span.kind === "tool" ? <SpanStages node={node} /> : null}
      {span.totalTokens > 0 ? <SpanTokens span={span} /> : null}
    </div>
  );
}

export function TraceInspector({
  detail,
  loading,
  node,
  onClose,
}: {
  readonly detail: TraceSpanDetail | undefined;
  readonly loading: boolean;
  readonly node: TraceSpanNode;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation();
  const tabs = tabsForSpan(node, detail);
  const [activeTab, setActiveTab] = React.useState<InspectorTab>(() =>
    defaultTab(node, tabs)
  );
  const onlyTab = tabs.length === 1 ? tabs[0] : undefined;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <InspectorHeader node={node} onClose={onClose} />
      {onlyTab === undefined ? (
        <Tabs
          className="flex min-h-0 flex-1 flex-col gap-0"
          onValueChange={(next) => {
            if (next !== null) {
              setActiveTab(next as InspectorTab);
            }
          }}
          value={tabs.includes(activeTab) ? activeTab : defaultTab(node, tabs)}
        >
          <div className="shrink-0 px-3 pb-3">
            <TabsList
              aria-label={t("trace.inspector.sections")}
              className="flex h-8 w-full items-center justify-start gap-0.5 rounded-lg bg-muted p-0.5"
              variant="default"
            >
              {tabs.map((tab) => (
                <TabsTrigger
                  className="h-7 flex-1 px-2 text-xs"
                  key={tab}
                  value={tab}
                >
                  {t(`trace.inspector.tabs.${tab}`)}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          {tabs.map((tab) => (
            <TabsContent
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
              key={tab}
              value={tab}
            >
              <ScrollArea
                className="min-h-0 flex-1"
                viewportClassName="scroll-fade"
              >
                <div className="px-3 pb-4">
                  <TabContent
                    detail={detail}
                    loading={loading}
                    node={node}
                    tab={tab}
                  />
                </div>
              </ScrollArea>
            </TabsContent>
          ))}
        </Tabs>
      ) : (
        <ScrollArea className="min-h-0 flex-1" viewportClassName="scroll-fade">
          <div className="px-3 pb-4">
            <TabContent
              detail={detail}
              loading={loading}
              node={node}
              tab={onlyTab}
            />
          </div>
        </ScrollArea>
      )}
    </div>
  );
}
