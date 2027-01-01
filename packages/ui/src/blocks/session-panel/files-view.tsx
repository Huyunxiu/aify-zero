/**
 * Session panel `Files View` sharing the unified Extension/MIME Viewer Registry
 * (`resolveFileViewer` + `FileViewer`) with kernel `Outputs`.
 */
import type { CodeViewItem, FileContents } from "@pierre/diffs";
import { CodeView } from "@pierre/diffs/react";
import type { CodeViewHandle } from "@pierre/diffs/react";
import {
  FileTree,
  useFileTree,
  useFileTreeSelection,
} from "@pierre/trees/react";
import { useQuery } from "@tanstack/react-query";
import {
  mediaTypeOfPath,
  resolveFileViewer,
  singleFileDeliverableKindOf,
} from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import {
  ExternalOpenContextMenu,
  ExternalOpenSplitButton,
} from "@workspace/ui/blocks/preview/external-open-menu";
import { FileViewer } from "@workspace/ui/blocks/preview/file-viewer";
import { PluginFileViewerHost } from "@workspace/ui/blocks/preview/file-viewer-open-with";
import { useContentVersion } from "@workspace/ui/blocks/session-panel/use-content-version";
import { useTheme } from "@workspace/ui/blocks/theme-provider";
import { Button } from "@workspace/ui/components/button";
import { InputCopyButton } from "@workspace/ui/components/input-copy-button";
import { FolderTreeIcon } from "@workspace/ui/icons";
import { useCanOpenLocally } from "@workspace/ui/lib/desktop";
import { client } from "@workspace/ui/lib/transport/orpc";
import {
  ancestorDirectories,
  fileNameOf,
  isDirectoryPath,
  treePathOf,
} from "@workspace/ui/lib/workspace-path";
import * as React from "react";
import { useTranslation } from "react-i18next";

import type { FileOpenTarget } from "../transcript/markdown-link";
import { CODE_VIEW_STYLE, codeViewOptions } from "./code-preview";
import { selectOnlyPath, treeStyle } from "./file-tree";
import { Hint } from "./hint";
import { SplitLayout, useTreePanel } from "./split-layout";

export type FilesViewProps = {
  readonly active?: boolean;
  readonly onActiveFileChange: (path: string | null) => void;
  readonly onModelContextUpdated?: () => void;
  readonly onPrefillComposer?: (text: string) => void;
  readonly onRootNameChange: (name: string) => void;
  readonly openRequest?: FileOpenTarget;
  readonly rootName: string | null;
  readonly sessionId: string;
  readonly target: FileOpenTarget | null;
};

function directoryKey(path: string): string {
  if (path === "" || path.endsWith("/")) {
    return path;
  }
  return `${path}/`;
}

function apiPathOf(directory: string): string {
  return directory === "" ? "." : directory.replace(/\/+$/, "");
}

function childPath(
  directory: string,
  name: string,
  isDirectory: boolean
): string {
  return `${directory}${name}${isDirectory ? "/" : ""}`;
}

function fileUrl(sessionId: string, path: string): string {
  const url = new URL("api/workspace/file", document.baseURI);
  url.searchParams.set("sessionId", sessionId);
  url.searchParams.set("path", path);
  return url.href;
}

/** Resolve a workspace-relative path (or `.`) to its local absolute path. */
export async function locateWorkspaceAbsolutePath(
  sessionId: string,
  path: string
): Promise<string> {
  const located = await client.workspace.locate({ sessionId, path });
  return located.absolutePath;
}

export function FilesView({
  active = true,
  onActiveFileChange,
  onModelContextUpdated,
  onPrefillComposer,
  onRootNameChange,
  openRequest,
  rootName,
  sessionId,
  target,
}: FilesViewProps) {
  const activeFile = target?.path ?? null;
  const { t } = useTranslation();
  const isDark = useTheme().resolvedMode === "dark";
  const canOpenLocally = useCanOpenLocally();
  const { model } = useFileTree({
    paths: [],
    density: "default",
    icons: "complete",
    initialExpansion: "closed",
    // Keep baseline disabled so `renderContextMenu` toggles context menus reactively.
    composition: {
      contextMenu: {
        enabled: false,
        triggerMode: "right-click",
      },
    },
  });
  const selected = useFileTreeSelection(model);

  const [entryCount, setEntryCount] = React.useState<number | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [showTree, setShowTree] = React.useState(true);
  const treeRef = useTreePanel(showTree);

  const loaded = React.useRef(new Set<string>());
  const pending = React.useRef(new Map<string, Promise<void>>());

  const loadDirectory = React.useCallback(
    async (input: string): Promise<void> => {
      const directory = directoryKey(input);
      if (loaded.current.has(directory)) {
        return;
      }
      const inFlight = pending.current.get(directory);
      if (inFlight !== undefined) {
        await inFlight;
        return;
      }

      const load = (async (): Promise<void> => {
        try {
          const listing = await client.workspace.list({
            sessionId,
            path: apiPathOf(directory),
          });
          const paths = listing.entries.map((entry) =>
            childPath(directory, entry.name, entry.type === "directory")
          );
          if (paths.length > 0) {
            model.batch(paths.map((path) => ({ path, type: "add" as const })));
            const item = model.getItem(directory);
            if (item !== null && "expand" in item) {
              item.expand();
            }
          }
          loaded.current.add(directory);
          setLoadError(null);
          if (directory === "") {
            setEntryCount(listing.entries.length);
            onRootNameChange(listing.rootName);
          }
        } catch (error) {
          setLoadError(getErrorMessage(error) ?? null);
        }
      })();

      pending.current.set(directory, load);
      try {
        await load;
      } finally {
        pending.current.delete(directory);
      }
    },
    [model, onRootNameChange, sessionId]
  );

  React.useEffect(() => {
    void loadDirectory("");
  }, [loadDirectory]);

  React.useEffect(() => {
    if (openRequest === undefined) {
      return;
    }
    const treePath = treePathOf(openRequest.path);
    if (treePath === null) {
      return;
    }
    let cancelled = false;
    const open = async (): Promise<void> => {
      for (const directory of ["", ...ancestorDirectories(treePath)]) {
        await loadDirectory(directory);
        if (cancelled) {
          return;
        }
        if (directory === "") {
          continue;
        }
        const item = model.getItem(directory);
        if (item !== null && "expand" in item) {
          item.expand();
        }
      }
      if (cancelled) {
        return;
      }
      const item = model.getItem(treePath) ?? model.getItem(`${treePath}/`);
      if (item === null) {
        return;
      }
      const nodePath = item.getPath();
      selectOnlyPath(model, nodePath);
      model.focusPath(nodePath);
      model.scrollToPath(nodePath, { offset: "nearest" });
      if (item.isDirectory()) {
        onActiveFileChange(null);
      }
    };
    void open();
    return () => {
      cancelled = true;
    };
  }, [openRequest, loadDirectory, model, onActiveFileChange]);

  React.useEffect(
    () =>
      model.subscribe(() => {
        const count = model.getVisibleCount();
        if (count === 0) {
          return;
        }
        for (const row of model.getVisibleRows(0, count - 1)) {
          if (row.kind === "directory" && row.isExpanded) {
            void loadDirectory(row.path);
          }
        }
      }),
    [model, loadDirectory]
  );

  const [current] = selected;
  React.useEffect(() => {
    if (current === undefined) {
      return;
    }
    if (isDirectoryPath(current)) {
      void loadDirectory(current);
      return;
    }
    onActiveFileChange(current);
  }, [current, loadDirectory, onActiveFileChange]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b pl-2 pr-4">
        <InputCopyButton
          label={t("files.copyPath")}
          truncate="start"
          value={activeFile ?? rootName ?? ""}
        />
        <div className="flex items-center gap-1.5">
          <ExternalOpenSplitButton
            filename={
              activeFile !== null
                ? fileNameOf(activeFile)
                : (rootName ?? "workspace")
            }
            kind={activeFile !== null ? "file" : "directory"}
            mediaType={
              activeFile !== null ? mediaTypeOfPath(activeFile) : undefined
            }
            resolvePath={() =>
              locateWorkspaceAbsolutePath(sessionId, activeFile ?? ".")
            }
          />
          <Button
            aria-label={showTree ? t("files.hideTree") : t("files.showTree")}
            aria-pressed={showTree}
            className="shrink-0"
            onClick={() => setShowTree((visible) => !visible)}
            size="icon-sm"
            variant="ghost"
          >
            <FolderTreeIcon className="size-4" />
          </Button>
        </div>
      </div>
      <SplitLayout
        left={
          activeFile === null ? null : (
            <FilePreview
              active={active}
              endLine={target?.endLine}
              key={activeFile}
              line={target?.line}
              onModelContextUpdated={onModelContextUpdated}
              onPrefillComposer={onPrefillComposer}
              path={activeFile}
              sessionId={sessionId}
            />
          )
        }
        showTree={showTree}
        tree={
          <>
            {loadError === null ? null : (
              <p className="px-3 py-2 text-destructive text-xs">{loadError}</p>
            )}
            {entryCount === 0 ? (
              <p className="px-3 text-muted-foreground text-xs">
                {t("files.empty")}
              </p>
            ) : null}
            <div className="min-h-0 flex-1 py-1">
              <FileTree
                model={model}
                renderContextMenu={
                  canOpenLocally
                    ? (item, context) => (
                        <ExternalOpenContextMenu
                          anchorRect={context.anchorRect}
                          filename={item.name}
                          kind={item.kind}
                          mediaType={
                            item.kind === "file"
                              ? mediaTypeOfPath(item.path)
                              : undefined
                          }
                          onClose={() => context.close()}
                          resolvePath={() =>
                            locateWorkspaceAbsolutePath(
                              sessionId,
                              apiPathOf(item.path)
                            )
                          }
                        />
                      )
                    : undefined
                }
                style={treeStyle(isDark)}
              />
            </div>
          </>
        }
        treeRef={treeRef}
      />
    </div>
  );
}

type FilePreviewProps = {
  readonly active?: boolean;
  readonly sessionId: string;
  readonly path: string;
  readonly endLine?: number | undefined;
  readonly line?: number | undefined;
  readonly onModelContextUpdated?: () => void;
  readonly onPrefillComposer?: (text: string) => void;
};

const PREVIEW_LIMIT = 400;
const MAX_PREVIEW_LIMIT = 5000;

function FilePreview({
  active = true,
  sessionId,
  path,
  line,
  endLine,
  onModelContextUpdated,
  onPrefillComposer,
}: FilePreviewProps) {
  const { t } = useTranslation();
  const { resolvedMode, themeId } = useTheme();
  const isDark = resolvedMode === "dark";
  const [previewMode, setPreviewMode] = React.useState<"preview" | "source">(
    "preview"
  );
  const viewerRef = React.useRef<CodeViewHandle<undefined, undefined>>(null);
  const mediaType = mediaTypeOfPath(path);
  const resolved = resolveFileViewer({ path, mediaType });
  const usesBinaryOutlet =
    resolved.viewer === "image" ||
    resolved.viewer === "audio" ||
    resolved.viewer === "video" ||
    resolved.viewer === "pdf" ||
    resolved.viewer === "file-card";
  const name = fileNameOf(path);
  const url = fileUrl(sessionId, path);

  const lastLine = endLine ?? line;
  const limit =
    lastLine === undefined
      ? PREVIEW_LIMIT
      : Math.min(MAX_PREVIEW_LIMIT, Math.max(PREVIEW_LIMIT, lastLine + 50));
  const read = useQuery({
    queryKey: ["workspace-file", sessionId, path, limit],
    queryFn: () => client.workspace.read({ sessionId, path, offset: 1, limit }),
    enabled: !usesBinaryOutlet,
    retry: false,
  });
  const statQuery = useQuery({
    queryKey: ["workspace-stat", sessionId, path],
    queryFn: () => client.workspace.stat({ sessionId, path }),
    enabled: resolved.viewer === "file-card",
    retry: false,
  });

  const contents = read.data?.kind === "text" ? read.data.text : "";
  const id = path;
  const version = useContentVersion(read.data);
  const items = React.useMemo<CodeViewItem<undefined>[]>(
    () => [
      {
        file: { contents, name } satisfies FileContents,
        id,
        type: "file",
        version,
      },
    ],
    [contents, id, name, version]
  );
  const options = React.useMemo(
    () => codeViewOptions({ isDark, themeId }),
    [isDark, themeId]
  );

  React.useEffect(() => {
    setPreviewMode("preview");
  }, [path]);

  React.useEffect(() => {
    if (line === undefined) {
      return;
    }
    const viewer = viewerRef.current;
    if (viewer === null) {
      return;
    }
    if (endLine !== undefined && endLine > line) {
      viewer.scrollTo({
        align: "center",
        behavior: "instant",
        id,
        range: { end: endLine, start: line },
        type: "range",
      });
      return;
    }
    viewer.scrollTo({
      align: "center",
      behavior: "instant",
      id,
      lineNumber: line,
      type: "line",
    });
  }, [contents, endLine, id, line]);

  const sharedEntry = [
    {
      relativePath: path,
      sha256: "0".repeat(64),
      bytes: statQuery.data?.bytes ?? 0,
      mediaType,
    },
  ];
  const deliverableKind = singleFileDeliverableKindOf(path, mediaType);

  const workspaceTarget = { source: "workspace", sessionId, path } as const;
  const wrapWithPluginHost = (builtInNode: React.ReactNode) => (
    <PluginFileViewerHost
      active={active}
      builtIn={resolved}
      bytes={statQuery.data?.bytes}
      disableDefaultPlugin={line !== undefined}
      fileTarget={workspaceTarget}
      mediaType={mediaType}
      name={name}
      onModelContextUpdated={onModelContextUpdated}
      onPrefillComposer={onPrefillComposer}
      path={path}
      sessionId={sessionId}
    >
      {builtInNode}
    </PluginFileViewerHost>
  );

  if (usesBinaryOutlet) {
    return wrapWithPluginHost(
      <FileViewer
        buildFileUrl={() => url}
        entryPath={path}
        fileCount={1}
        files={sharedEntry}
        kind={deliverableKind}
        localEntryPath={statQuery.data?.absolutePath}
        mode={previewMode}
        resolveExternalPath={() => locateWorkspaceAbsolutePath(sessionId, path)}
        title={name}
        totalBytes={statQuery.data?.bytes ?? 0}
      />
    );
  }

  if (read.isPending) {
    return <p className="p-4 text-muted-foreground text-sm">…</p>;
  }

  if (read.isError) {
    return (
      <p className="p-4 text-destructive text-sm">
        {getErrorMessage(read.error)}
      </p>
    );
  }

  if (read.data.kind === "refused") {
    return wrapWithPluginHost(
      <Hint>{t(`files.refused.${read.data.reason}`)}</Hint>
    );
  }

  if (resolved.supportsSourceToggle && line === undefined) {
    return wrapWithPluginHost(
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center justify-end gap-1 border-b px-3 py-1">
          <Button
            onClick={() => setPreviewMode("preview")}
            size="xs"
            type="button"
            variant={previewMode === "preview" ? "secondary" : "ghost"}
          >
            {t("outputs.modePreview")}
          </Button>
          <Button
            onClick={() => setPreviewMode("source")}
            size="xs"
            type="button"
            variant={previewMode === "source" ? "secondary" : "ghost"}
          >
            {t("outputs.modeSource")}
          </Button>
        </div>
        <div className="min-h-0 flex-1">
          <FileViewer
            buildFileUrl={() => url}
            entryPath={path}
            fileCount={1}
            files={sharedEntry}
            kind={deliverableKind}
            mode={previewMode}
            staticHtmlSource={
              resolved.viewer === "static-html"
                ? { source: "workspace", sessionId, path }
                : undefined
            }
            text={contents}
            title={name}
            totalBytes={0}
          />
        </div>
      </div>
    );
  }

  const highlight =
    line === undefined || line > limit
      ? null
      : {
          id,
          range: { end: Math.min(endLine ?? line, limit), start: line },
        };

  return wrapWithPluginHost(
    <CodeView
      className="h-full"
      items={items}
      options={options}
      ref={viewerRef}
      selectedLines={highlight}
      style={CODE_VIEW_STYLE}
    />
  );
}
