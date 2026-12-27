import { parseInlineViewFence } from "@workspace/shared/plugin";
import type { PluginViewUiRef } from "@workspace/shared/plugin";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Maximize2Icon, PanelRightIcon, XIcon } from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { useInlineViewBudget } from "./inline-view-budget";
import { usePluginViewTurnContext } from "./plugin-view-context";
import { PluginViewFrame } from "./plugin-view-frame";

/**
 * Render one `aify-view` fenced Markdown block inside prose.
 *
 * Uses `IntersectionObserver` lazy loading plus the session-scoped active-iframe
 * budget so long transcripts collapse older inline views to clickable cards.
 */
export function InlinePluginView({
  code,
  incomplete,
}: {
  readonly code: string;
  readonly incomplete: boolean;
}) {
  const { t } = useTranslation();
  const ctx = usePluginViewTurnContext();
  const budget = useInlineViewBudget();
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = React.useState(false);
  const release = budget?.release;
  const [fullscreenOpen, setFullscreenOpen] = React.useState(false);
  const [docked, setDocked] = React.useState(false);
  // React reports a mount with no live iframe until the render URL exists.
  const mountedLocally = React.useRef(false);

  const spec = React.useMemo(() => parseInlineViewFence(code), [code]);
  const uiRef = spec ? ctx?.viewsByHandle.get(spec.id) : undefined;
  const rawText = spec ? ctx?.rawTextByHandle.get(spec.id) : undefined;

  const activate = budget?.activate;
  const viewHandle = uiRef?.viewHandle;
  const isLive =
    viewHandle !== undefined && (budget ? budget.isActive(viewHandle) : true);
  const inlineVisible = React.useRef(false);
  const panelStillOpen = React.useRef(false);
  React.useEffect(() => {
    const el = containerRef.current;
    if (!el || !activate || !viewHandle || docked || expanded) {
      return;
    }
    inlineVisible.current = false;
    if (typeof IntersectionObserver === "undefined") {
      inlineVisible.current = true;
      activate(viewHandle);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        inlineVisible.current = entries.some((entry) => entry.isIntersecting);
        if (inlineVisible.current) {
          activate(viewHandle);
        }
      },
      { rootMargin: "200px 0px" }
    );
    observer.observe(el);
    return () => {
      panelStillOpen.current = Boolean(
        el.querySelector('[data-part="plugin-view-iframe"]')
      );
      observer.disconnect();
    };
  }, [viewHandle, activate, docked, expanded]);

  if (incomplete) {
    return (
      <div
        aria-hidden="true"
        className="my-3 h-28 animate-pulse rounded-lg border bg-muted/30"
        data-part="inline-view-skeleton"
      />
    );
  }

  if (!spec || !uiRef) {
    return (
      <div
        className="my-3 rounded-lg border border-dashed bg-muted/20 px-3 py-2 text-xs text-muted-foreground"
        data-part="inline-view-fallback"
      >
        {t(
          "pluginCanvas.inlineViewUnavailable",
          "Plugin View unavailable ({{id}})",
          { id: spec?.id ?? "invalid" }
        )}
      </div>
    );
  }

  if (viewHandle === undefined) {
    return null;
  }

  if (docked) {
    return (
      <div
        className="my-3 flex items-center justify-between rounded-lg border bg-muted/30 px-3 py-2 text-xs"
        data-part="inline-view-docked"
      >
        <span className="truncate font-medium">{uiRef.title}</span>
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground">
            {t("pluginCanvas.dockedInPanel", "Docked in panel")}
          </span>
          <Button onClick={() => setDocked(false)} size="sm" variant="ghost">
            {t("pluginCanvas.restoreInline", "Show inline")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "my-3 overflow-hidden rounded-lg border bg-card",
        uiRef.prefersBorder === false && "border-transparent"
      )}
      data-part="inline-view"
      ref={containerRef}
    >
      <div className="flex items-center justify-between border-b bg-muted/30 px-3 py-1.5 text-xs">
        <span className="truncate font-medium">{uiRef.title}</span>
        <div className="flex items-center gap-1">
          {ctx?.onDockView && (
            <Button
              aria-label={t("pluginCanvas.dockToPanel", "Dock to panel")}
              onClick={() => {
                ctx.onDockView?.(uiRef);
                setDocked(true);
              }}
              size="icon"
              variant="ghost"
            >
              <PanelRightIcon className="size-3.5" />
            </Button>
          )}
          <Button
            aria-label={t("pluginCanvas.fullscreen", "Fullscreen")}
            onClick={() => setFullscreenOpen(true)}
            size="icon"
            variant="ghost"
          >
            <Maximize2Icon className="size-3.5" />
          </Button>
        </div>
      </div>
      {isLive || expanded ? (
        <PluginViewFrame
          onCanActivate={() => {
            if (!inlineVisible.current) {
              return false;
            }
            activate?.(viewHandle);
            return true;
          }}
          canonicalId={uiRef.canonicalId}
          csp={uiRef.csp}
          displayMode="inline"
          entry={uiRef.entry}
          initialHeight={spec.height}
          onModelContextUpdated={ctx?.onModelContextUpdated}
          onPrefillComposer={ctx?.onPrefillComposer}
          onRequestDisplayMode={(mode) => {
            if (mode === "panel" && ctx?.onDockView) {
              ctx.onDockView(uiRef);
              setDocked(true);
            } else if (mode === "fullscreen") {
              setFullscreenOpen(true);
            }
          }}
          permissions={uiRef.permissions}
          rawFallbackText={rawText}
          resourceUri={uiRef.resourceUri}
          serverKey={uiRef.serverKey}
          sessionId={ctx?.sessionId}
          snapshotId={uiRef.snapshotId}
          bindingId={uiRef.bindingId}
          onMountState={(active) => {
            if (active) {
              mountedLocally.current =
                inlineVisible.current &&
                Boolean(
                  containerRef.current?.querySelector(
                    '[data-part="plugin-view-iframe"]'
                  )
                );
              if (!inlineVisible.current) {
                release?.(viewHandle);
              }
              return;
            }
            if (!mountedLocally.current) {
              return;
            }
            mountedLocally.current = false;
            if (panelStillOpen.current) {
              panelStillOpen.current = false;
              setDocked(true);
            } else if (release) {
              release?.(viewHandle);
            }
          }}
          title={uiRef.title}
          trust={uiRef.trust}
          viewId={uiRef.viewId}
          viewKey={`${uiRef.canonicalId}:${uiRef.viewId}:${uiRef.snapshotId}`}
        />
      ) : (
        <div className="flex items-center justify-between px-3 py-3 text-xs">
          <span className="text-muted-foreground">
            {t("pluginCanvas.collapsedByBudget", "Collapsed to save memory")}
          </span>
          <Button onClick={() => setExpanded(true)} size="sm" variant="outline">
            {t("pluginCanvas.expandView", "Expand")}
          </Button>
        </div>
      )}

      <PluginViewFullscreenDialog
        onModelContextUpdated={ctx?.onModelContextUpdated}
        onOpenChange={setFullscreenOpen}
        onPrefillComposer={ctx?.onPrefillComposer}
        open={fullscreenOpen}
        rawFallbackText={rawText}
        sessionId={ctx?.sessionId}
        uiRef={uiRef}
      />
    </div>
  );
}

function PluginViewFullscreenDialog({
  open,
  onOpenChange,
  uiRef,
  sessionId,
  rawFallbackText,
  onPrefillComposer,
  onModelContextUpdated,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly uiRef: PluginViewUiRef;
  readonly sessionId?: string;
  readonly rawFallbackText?: string;
  readonly onPrefillComposer?: (text: string) => void;
  readonly onModelContextUpdated?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="flex h-[85vh] max-w-[90vw] flex-col p-0">
        <DialogHeader className="flex-row items-center justify-between border-b px-4 py-2">
          <DialogTitle className="text-sm">{uiRef.title}</DialogTitle>
          <Button
            aria-label={t("pluginCanvas.close")}
            onClick={() => onOpenChange(false)}
            size="icon"
            variant="ghost"
          >
            <XIcon className="size-4" />
          </Button>
        </DialogHeader>
        <div className="min-h-0 flex-1">
          <PluginViewFrame
            canonicalId={uiRef.canonicalId}
            className="h-full"
            csp={uiRef.csp}
            displayMode="fullscreen"
            entry={uiRef.entry}
            onModelContextUpdated={onModelContextUpdated}
            onPrefillComposer={onPrefillComposer}
            permissions={uiRef.permissions}
            bindingId={uiRef.bindingId}
            rawFallbackText={rawFallbackText}
            resourceUri={uiRef.resourceUri}
            serverKey={uiRef.serverKey}
            sessionId={sessionId}
            snapshotId={uiRef.snapshotId}
            title={uiRef.title}
            trust={uiRef.trust}
            viewId={uiRef.viewId}
            viewKey={`${uiRef.canonicalId}:${uiRef.viewId}:${uiRef.snapshotId}`}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Lightweight live progress card surfaced while a UI tool call is in `input-streaming`. */
export function StreamingPluginToolCard({
  toolName,
  partialInput,
}: {
  readonly toolName: string;
  readonly partialInput?: string;
}) {
  const { t } = useTranslation();
  const [showInput, setShowInput] = React.useState(false);

  return (
    <div
      className="my-2 overflow-hidden rounded-lg border bg-card"
      data-part="plugin-view-streaming"
    >
      <div className="flex items-center justify-between px-3 py-2 text-xs">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="size-2 animate-pulse rounded-full bg-primary"
          />
          <span className="font-medium">
            {t("pluginCanvas.buildingView", "Building interactive view…")}
          </span>
          <span className="font-mono text-muted-foreground">{toolName}</span>
        </div>
        {partialInput !== undefined && partialInput.length > 0 && (
          <Button
            onClick={() => setShowInput((v) => !v)}
            size="sm"
            variant="ghost"
          >
            {showInput
              ? t("pluginCanvas.hideInput")
              : t("pluginCanvas.showInput")}
          </Button>
        )}
      </div>
      {showInput && partialInput && (
        <pre className="max-h-40 overflow-auto border-t bg-muted/30 p-3 font-mono text-xs whitespace-pre-wrap">
          {partialInput}
        </pre>
      )}
    </div>
  );
}

/**
 * Framed + Dock in-transcript card stack (max 1 active stack per turn with
 * segmented tabs for multiple tool views).
 */
export function FramedPluginViewStack({
  views,
  rawTextByHandle,
  sessionId,
  onDockView,
  onPrefillComposer,
  onModelContextUpdated,
}: {
  readonly views: readonly PluginViewUiRef[];
  readonly rawTextByHandle?: ReadonlyMap<string, string>;
  readonly sessionId?: string;
  readonly onDockView?: (uiRef: PluginViewUiRef) => void;
  readonly onPrefillComposer?: (text: string) => void;
  readonly onModelContextUpdated?: () => void;
}) {
  const { t } = useTranslation();
  const budget = useInlineViewBudget();
  const [selectedHandle, setSelectedHandle] = React.useState(
    () =>
      views.find((view) => budget?.isActive(view.viewHandle))?.viewHandle ??
      views[0]?.viewHandle ??
      ""
  );
  const release = budget?.release;
  const [dockedHandles, setDockedHandles] = React.useState<Set<string>>(
    () => new Set()
  );
  const [fullscreenOpen, setFullscreenOpen] = React.useState(false);
  const active = views.find((v) => v.viewHandle === selectedHandle) ?? views[0];
  const elRef = React.useRef<HTMLDivElement | null>(null);
  const visible = React.useRef(false);
  const activate = budget?.activate;
  const viewHandle = active?.viewHandle;
  React.useEffect(() => {
    const el = elRef.current;
    if (!el || !activate || !viewHandle) {
      return;
    }
    visible.current = false;
    if (typeof IntersectionObserver === "undefined") {
      visible.current = true;
      activate(viewHandle);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        visible.current = entries.some((entry) => entry.isIntersecting);
        // The frame mount must not evict the frame that the observer just activated.
        if (visible.current) {
          activate(viewHandle);
        }
      },
      { rootMargin: "200px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [viewHandle, active?.serverKey, activate]);
  React.useLayoutEffect(() => {
    if (elRef.current && viewHandle) {
      elRef.current.dataset.expensiveActive = viewHandle;
    }
  });
  if (!active) {
    return null;
  }

  const isDocked = dockedHandles.has(active.viewHandle);
  const viewAvailable = budget?.isActive(active.viewHandle) ?? true;

  return (
    <div
      className="my-2 overflow-hidden rounded-lg border bg-card"
      data-part="plugin-view-framed"
      ref={elRef}
    >
      <div className="flex items-center justify-between gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs">
        <div className="flex min-w-0 items-center gap-1">
          {views.length > 1 ? (
            views.map((view) => (
              <button
                className={cn(
                  "truncate rounded px-2 py-0.5 transition-colors",
                  view.viewHandle === active.viewHandle
                    ? "bg-background font-medium text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                )}
                key={view.viewHandle}
                onClick={() => setSelectedHandle(view.viewHandle)}
                type="button"
              >
                {view.title}
              </button>
            ))
          ) : (
            <span className="truncate font-medium">{active.title}</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {onDockView && !isDocked && (
            <Button
              aria-label={t("pluginCanvas.dockToPanel", "Dock to panel")}
              onClick={() => {
                onDockView(active);
                setDockedHandles((prev) =>
                  new Set(prev).add(active.viewHandle)
                );
              }}
              size="icon"
              variant="ghost"
            >
              <PanelRightIcon className="size-3.5" />
            </Button>
          )}
          <Button
            aria-label={t("pluginCanvas.fullscreen", "Fullscreen")}
            onClick={() => setFullscreenOpen(true)}
            size="icon"
            variant="ghost"
          >
            <Maximize2Icon className="size-3.5" />
          </Button>
        </div>
      </div>

      {isDocked ? (
        <div className="flex items-center justify-between px-3 py-2 text-xs">
          <span className="text-muted-foreground">
            {t("pluginCanvas.dockedInPanel", "Docked in panel")}
          </span>
          <Button
            onClick={() =>
              setDockedHandles((prev) => {
                const next = new Set(prev);
                next.delete(active.viewHandle);
                return next;
              })
            }
            size="sm"
            variant="ghost"
          >
            {t("pluginCanvas.restoreInline", "Show inline")}
          </Button>
        </div>
      ) : viewAvailable ? (
        <PluginViewFrame
          bindingId={active.bindingId}
          onMountState={(mounted) => {
            if (mounted) {
              if (!visible.current) {
                release?.(active.viewHandle);
                return;
              }
              setDockedHandles((prev) => {
                const next = new Set(prev);
                next.delete(active.viewHandle);
                return next;
              });
            } else {
              const panelStillOpen = [
                ...(elRef.current?.parentElement?.querySelectorAll(
                  '[data-part="plugin-view-iframe"]'
                ) ?? []),
              ].some(
                (node) =>
                  node.getAttribute("title") === active.title &&
                  !node.closest('[data-part="plugin-view-framed"]')
              );
              if (!panelStillOpen) {
                setDockedHandles((prev) =>
                  new Set(prev).add(active.viewHandle)
                );
              }
              release?.(active.viewHandle);
            }
          }}
          canonicalId={active.canonicalId}
          csp={active.csp}
          displayMode="inline"
          entry={active.entry}
          onModelContextUpdated={onModelContextUpdated}
          onPrefillComposer={onPrefillComposer}
          onRequestDisplayMode={(mode) => {
            if (mode === "panel" && onDockView) {
              onDockView(active);
              setDockedHandles((prev) => new Set(prev).add(active.viewHandle));
            } else if (mode === "fullscreen") {
              setFullscreenOpen(true);
            }
          }}
          permissions={active.permissions}
          rawFallbackText={rawTextByHandle?.get(active.viewHandle)}
          resourceUri={active.resourceUri}
          serverKey={active.serverKey}
          sessionId={sessionId}
          snapshotId={active.snapshotId}
          title={active.title}
          trust={active.trust}
          viewId={active.viewId}
          viewKey={`${active.canonicalId}:${active.viewId}:${active.snapshotId}`}
        />
      ) : (
        <div className="flex items-center justify-between px-3 py-3 text-xs">
          <span className="text-muted-foreground">
            {t("pluginCanvas.collapsedByBudget", "Collapsed to save memory")}
          </span>
          <Button
            onClick={() => budget?.activate(active.viewHandle)}
            size="sm"
            variant="outline"
          >
            {t("pluginCanvas.expandView", "Expand")}
          </Button>
        </div>
      )}

      <PluginViewFullscreenDialog
        onModelContextUpdated={onModelContextUpdated}
        onOpenChange={setFullscreenOpen}
        onPrefillComposer={onPrefillComposer}
        open={fullscreenOpen}
        rawFallbackText={rawTextByHandle?.get(active.viewHandle)}
        sessionId={sessionId}
        uiRef={active}
      />
    </div>
  );
}
