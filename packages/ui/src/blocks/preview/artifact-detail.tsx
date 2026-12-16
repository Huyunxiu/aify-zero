import { useQuery } from "@tanstack/react-query";
import type {
  ArtifactDetail,
  ArtifactKind,
  ArtifactRevision,
} from "@workspace/agent-client";
import { Badge } from "@workspace/ui/components/badge";
import { client } from "@workspace/ui/lib/orpc";
import { cn } from "@workspace/ui/lib/utils";
import { LayersIcon, XIcon } from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { Hint } from "../session-panel/hint";
import { ArtifactKindIcon } from "./artifact-kind-icon";
import { ArtifactPreview } from "./artifact-preview";
import { ArtifactRevisionControls } from "./artifact-toolbar";
import {
  artifactFileUrl,
  artifactHtmlAddressUrl,
  buildArtifactExternalOpener,
  primaryArtifactFile,
  useHtmlPreviewLocation,
} from "./artifact-url";

export type ArtifactDetailTabDescriptor = {
  readonly artifactId: string;
  readonly kind: ArtifactKind;
  readonly pinnedRevisionId?: string;
  readonly pinnedRevisionNumber?: number;
  readonly title: string;
};

type ArtifactDetailTabsState = {
  readonly activeTabId: string | null;
  readonly tabs: readonly ArtifactDetailTabDescriptor[];
};

type ArtifactDetailTabsAction =
  | { readonly type: "clearPin"; readonly artifactId: string }
  | { readonly type: "close"; readonly artifactId: string }
  | { readonly type: "open"; readonly tab: ArtifactDetailTabDescriptor }
  | { readonly type: "reset" }
  | { readonly type: "select"; readonly artifactId: string };

function artifactDetailTabsReducer(
  state: ArtifactDetailTabsState,
  action: ArtifactDetailTabsAction
): ArtifactDetailTabsState {
  switch (action.type) {
    case "reset": {
      return state.tabs.length === 0 && state.activeTabId === null
        ? state
        : { activeTabId: null, tabs: [] };
    }
    case "open": {
      if (state.tabs.some((tab) => tab.artifactId === action.tab.artifactId)) {
        return state.activeTabId === action.tab.artifactId
          ? state
          : { ...state, activeTabId: action.tab.artifactId };
      }
      return {
        activeTabId: action.tab.artifactId,
        tabs: [...state.tabs, action.tab],
      };
    }
    case "select": {
      if (
        state.activeTabId === action.artifactId ||
        !state.tabs.some((tab) => tab.artifactId === action.artifactId)
      ) {
        return state;
      }
      return { ...state, activeTabId: action.artifactId };
    }
    case "close": {
      const index = state.tabs.findIndex(
        (tab) => tab.artifactId === action.artifactId
      );
      if (index === -1) {
        return state;
      }
      const tabs = state.tabs.filter(
        (tab) => tab.artifactId !== action.artifactId
      );
      const activeTabId =
        state.activeTabId === action.artifactId
          ? ((tabs[index] ?? tabs[index - 1] ?? null)?.artifactId ?? null)
          : state.activeTabId;
      return { activeTabId, tabs };
    }
    case "clearPin": {
      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.artifactId === action.artifactId
            ? {
                ...tab,
                pinnedRevisionId: undefined,
                pinnedRevisionNumber: undefined,
              }
            : tab
        ),
      };
    }
    default: {
      const unhandled: never = action;
      return unhandled;
    }
  }
}

/** Tabs and active selection for artifact detail views beside the list. */
export function useArtifactDetailTabs() {
  return React.useReducer(artifactDetailTabsReducer, {
    activeTabId: null,
    tabs: [],
  });
}

export type ArtifactDetailTabStripProps = {
  readonly activeTabId: string | null;
  readonly onCloseTab: (artifactId: string) => void;
  readonly onSelectTab: (artifactId: string) => void;
  readonly tabs: readonly ArtifactDetailTabDescriptor[];
};

/** Tabs for the open artifact detail views beside the artifact list. */
export function ArtifactDetailTabStrip({
  activeTabId,
  onCloseTab,
  onSelectTab,
  tabs,
}: ArtifactDetailTabStripProps) {
  const { t } = useTranslation();

  return (
    <div
      aria-label={t("artifacts.openViews")}
      className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b px-2"
      data-part="artifact-detail-tabs"
      role="tablist"
    >
      {tabs.map((tab) => {
        const active = tab.artifactId === activeTabId;
        return (
          <div
            className={cn(
              "flex max-w-60 shrink-0 items-center rounded-md border text-xs transition-colors",
              active
                ? "border-border bg-accent text-accent-foreground"
                : "border-transparent text-muted-foreground hover:bg-accent/50"
            )}
            key={tab.artifactId}
          >
            <button
              aria-selected={active}
              className="flex min-w-0 items-center gap-1.5 px-2 py-1 text-left"
              onClick={() => onSelectTab(tab.artifactId)}
              role="tab"
              title={tab.title}
              type="button"
            >
              <ArtifactKindIcon
                className="size-3.5 shrink-0 text-muted-foreground"
                kind={tab.kind}
              />
              <span className="max-w-36 truncate font-medium">{tab.title}</span>
              {tab.pinnedRevisionNumber !== undefined ? (
                <Badge className="h-4 px-1 text-[10px]" variant="secondary">
                  v{tab.pinnedRevisionNumber}
                </Badge>
              ) : null}
            </button>
            <button
              aria-label={t("panel.closeTab", { name: tab.title })}
              className="mr-1 inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground"
              onClick={() => onCloseTab(tab.artifactId)}
              type="button"
            >
              <XIcon className="size-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export type ArtifactDetailActionsContext = {
  readonly activeRevision: ArtifactRevision;
  readonly detail: ArtifactDetail;
  readonly mode: "preview" | "source";
};

export type ArtifactDetailTabProps = {
  readonly active: boolean;
  readonly artifactId: string;
  readonly onPinnedRevisionUnavailable: () => void;
  readonly pinnedRevisionId?: string;
  readonly pinnedRevisionNumber?: number;
  readonly renderActions: (
    context: ArtifactDetailActionsContext
  ) => React.ReactNode;
};

/**
 * One artifact detail view. Inactive tabs stay mounted so their URL, mode, and
 * scroll state survive tab switches; only the active tab follows new revisions.
 */
export function ArtifactDetailTab({
  active,
  artifactId,
  onPinnedRevisionUnavailable,
  pinnedRevisionId,
  pinnedRevisionNumber,
  renderActions,
}: ArtifactDetailTabProps) {
  const { t } = useTranslation();
  const [mode, setMode] = React.useState<"preview" | "source">("preview");
  const [reloadKey, setReloadKey] = React.useState(0);
  const [selectedRevisionId, setSelectedRevisionId] = React.useState<
    string | null
  >(null);
  const reportedMissingRef = React.useRef<string | null>(null);

  const detailQuery = useQuery({
    queryKey: ["artifact-detail", artifactId],
    queryFn: () => client.artifact.get({ artifactId }),
    enabled: active,
  });

  const detail = detailQuery.data;
  const revisions = detail?.revisions ?? [];
  const latestRevision = revisions.at(-1) ?? detail?.currentRevision;
  const selectedRevision =
    selectedRevisionId !== null
      ? revisions.find((revision) => revision.id === selectedRevisionId)
      : undefined;
  const pinnedKey =
    pinnedRevisionNumber !== undefined
      ? `number:${pinnedRevisionNumber}`
      : pinnedRevisionId !== undefined
        ? `id:${pinnedRevisionId}`
        : null;
  const pinnedRevision =
    pinnedRevisionNumber !== undefined
      ? revisions.find(
          (revision) => revision.revisionNumber === pinnedRevisionNumber
        )
      : pinnedRevisionId !== undefined
        ? revisions.find((revision) => revision.id === pinnedRevisionId)
        : undefined;
  const activeRevision = selectedRevision ?? pinnedRevision ?? latestRevision;

  React.useEffect(() => {
    reportedMissingRef.current = null;
  }, [pinnedKey]);

  React.useEffect(() => {
    if (
      detail === undefined ||
      pinnedKey === null ||
      pinnedRevision !== undefined
    ) {
      return;
    }
    if (reportedMissingRef.current === pinnedKey) {
      return;
    }
    reportedMissingRef.current = pinnedKey;
    onPinnedRevisionUnavailable();
  }, [detail, onPinnedRevisionUnavailable, pinnedKey, pinnedRevision]);

  const localEntryPath =
    activeRevision !== undefined
      ? detail?.localEntryPaths?.[activeRevision.id]
      : undefined;
  const primaryFile =
    detail?.kind === "html" && activeRevision !== undefined
      ? primaryArtifactFile(activeRevision.files, activeRevision.entryPath)
      : undefined;
  const defaultHtmlUrl =
    detail?.kind === "html" && activeRevision !== undefined && primaryFile
      ? artifactFileUrl(
          detail.sessionId,
          activeRevision.id,
          primaryFile.relativePath
        )
      : undefined;
  const defaultHtmlAddress =
    detail?.kind === "html" && activeRevision !== undefined && primaryFile
      ? artifactHtmlAddressUrl(
          detail.sessionId,
          activeRevision.id,
          primaryFile.relativePath
        )
      : undefined;
  const htmlLocation = useHtmlPreviewLocation(
    defaultHtmlUrl,
    defaultHtmlAddress
  );
  const openExternal =
    detail && activeRevision
      ? buildArtifactExternalOpener({
          artifactId: detail.id,
          sessionId: detail.sessionId,
          revision: activeRevision,
          kind: detail.kind,
        })
      : undefined;

  if (detailQuery.isPending && detail === undefined) {
    return <Hint>{t("artifacts.loading")}</Hint>;
  }

  if (!detail || !activeRevision) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center"
        data-part="artifact-missing"
      >
        <LayersIcon className="size-7 text-muted-foreground" />
        <p className="font-medium text-foreground text-sm">
          {t("artifacts.missing")}
        </p>
        <p className="max-w-xs text-muted-foreground text-xs">
          {t("artifacts.missingHint")}
        </p>
      </div>
    );
  }

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-part="artifact-detail"
      data-artifact-id={detail.id}
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b pl-2 pr-3">
        <div
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1.5",
            // The HTML address bar shrinks to fit; clipping here would cut its focus line.
            detail.kind === "html" ? "overflow-visible" : "overflow-x-auto"
          )}
        >
          <ArtifactRevisionControls
            activeRevision={activeRevision}
            htmlUrl={htmlLocation.displayUrl}
            kind={detail.kind}
            mode={mode}
            onModeChange={setMode}
            onNavigateHtml={htmlLocation.navigate}
            onReload={() => setReloadKey((key) => key + 1)}
            onSelectRevision={(revision) => {
              setSelectedRevisionId(
                revision.id === latestRevision?.id ? null : revision.id
              );
            }}
            revisions={revisions}
          />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {renderActions({ activeRevision, detail, mode })}
        </div>
      </div>
      <div className="min-h-0 flex-1">
        <ArtifactPreview
          buildFileUrl={(relPath, opts) =>
            artifactFileUrl(detail.sessionId, activeRevision.id, relPath, opts)
          }
          description={activeRevision.description}
          entryPath={activeRevision.entryPath}
          fileCount={activeRevision.fileCount}
          files={activeRevision.files}
          htmlPreviewUrl={detail.kind === "html" ? htmlLocation.url : undefined}
          kind={detail.kind}
          localEntryPath={localEntryPath}
          mode={mode}
          onOpenExternal={openExternal}
          reloadKey={reloadKey}
          title={detail.title}
          totalBytes={activeRevision.totalBytes}
        />
      </div>
    </div>
  );
}
