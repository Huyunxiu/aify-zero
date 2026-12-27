import { useQuery } from "@tanstack/react-query";
import {
  matchPluginFileViewers,
  selectDefaultFileViewer,
} from "@workspace/agent-client";
import type {
  PluginFileViewerCandidate,
  ResolvedFileViewer,
} from "@workspace/agent-client";
import type {
  FileViewerTarget,
  PluginViewDescriptor,
} from "@workspace/shared/plugin";
import { Button } from "@workspace/ui/components/button";
import { client } from "@workspace/ui/lib/orpc";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { PluginViewFrame } from "../plugin-view/plugin-view-frame";

const PREF_STORAGE_PREFIX = "aify:file-viewer-pref:";

function readViewerPreference(extensionKey: string): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage.getItem(`${PREF_STORAGE_PREFIX}${extensionKey}`);
  } catch {
    return null;
  }
}

function writeViewerPreference(extensionKey: string, value: string): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(`${PREF_STORAGE_PREFIX}${extensionKey}`, value);
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

function toCandidate(
  descriptor: PluginViewDescriptor
): PluginFileViewerCandidate | null {
  if (descriptor.slot !== "fileViewer" || !descriptor.extensions?.length) {
    return null;
  }
  return {
    canonicalId: descriptor.canonicalId,
    viewId: descriptor.viewId,
    title: descriptor.title,
    extensions: descriptor.extensions,
    ...(descriptor.mediaTypes === undefined
      ? {}
      : { mediaTypes: descriptor.mediaTypes }),
    entry: descriptor.entry,
    trust: descriptor.trust,
    ...(descriptor.serverKey === undefined
      ? {}
      : { serverKey: descriptor.serverKey }),
    ...(descriptor.permissions === undefined
      ? {}
      : { permissions: descriptor.permissions }),
  };
}

export interface PluginFileViewerHostProps {
  readonly sessionId: string;
  readonly active?: boolean;
  readonly path: string;
  readonly name: string;
  readonly mediaType: string;
  readonly bytes?: number;
  readonly builtIn: ResolvedFileViewer;
  readonly fileTarget?: FileViewerTarget;
  readonly disableDefaultPlugin?: boolean;
  readonly onPrefillComposer?: (text: string) => void;
  readonly onModelContextUpdated?: () => void;
  readonly children: React.ReactNode;
}

/**
 * Shared `Open with...` host wrapping built-in `FileViewer` / `CodeView` so
 * installed plugins declaring `ui.fileViewers` can render or edit matching
 * files in both `Outputs` (`Deliverables`) and `Files View`.
 */
export function PluginFileViewerHost({
  sessionId,
  active = true,
  path,
  name,
  mediaType,
  bytes,
  builtIn,
  fileTarget,
  disableDefaultPlugin = false,
  onPrefillComposer,
  onModelContextUpdated,
  children,
}: PluginFileViewerHostProps) {
  const { t } = useTranslation();
  const viewsQuery = useQuery({
    queryKey: ["plugin-canvas-views", sessionId],
    queryFn: async () =>
      await client.plugin.canvas.listSessionViews({ sessionId }),
    enabled: Boolean(sessionId && fileTarget),
    staleTime: 30_000,
  });

  const fileViewers = React.useMemo(() => {
    const items = viewsQuery.data?.items ?? [];
    const out: {
      readonly candidate: PluginFileViewerCandidate;
      readonly descriptor: PluginViewDescriptor;
    }[] = [];
    for (const item of items) {
      const candidate = toCandidate(item);
      if (candidate) {
        out.push({ candidate, descriptor: item });
      }
    }
    return out;
  }, [viewsQuery.data?.items]);

  const matching = React.useMemo(
    () =>
      matchPluginFileViewers({
        path,
        mediaType,
        viewers: fileViewers.map((v) => v.candidate),
      }),
    [fileViewers, mediaType, path]
  );

  const prefExtKey =
    matching[0]?.matchedExtension ??
    path.split(".").pop()?.toLowerCase() ??
    mediaType;

  const [selectedKey, setSelectedKey] = React.useState<string | null>(null);
  React.useEffect(() => {
    setSelectedKey(null);
  }, [path]);

  const persistedPref = React.useMemo(
    () => (matching.length > 0 ? readViewerPreference(prefExtKey) : null),
    [matching.length, prefExtKey]
  );

  const effectivePref =
    selectedKey ?? (disableDefaultPlugin ? "builtin" : persistedPref);
  const chosen = selectDefaultFileViewer({
    builtIn,
    matchingPlugins: matching,
    preferredKey: effectivePref,
  });

  if (matching.length === 0 || !fileTarget) {
    return <>{children}</>;
  }

  const activeDescriptor =
    chosen.kind === "plugin"
      ? fileViewers.find(
          (v) =>
            v.descriptor.canonicalId === chosen.match.viewer.canonicalId &&
            v.descriptor.viewId === chosen.match.viewer.viewId
        )?.descriptor
      : undefined;

  const handleSelect = (nextKey: string) => {
    setSelectedKey(nextKey);
    writeViewerPreference(prefExtKey, nextKey);
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-part="file-viewer-open-with"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-1 text-xs">
        <span className="text-muted-foreground">
          {t("outputs.openWith", "Open with")}
        </span>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            onClick={() => handleSelect("builtin")}
            size="xs"
            type="button"
            variant={chosen.kind === "builtin" ? "secondary" : "ghost"}
          >
            {t("outputs.viewerBuiltIn", "Built-in")}
          </Button>
          {matching.map((item) => {
            const isSelected =
              chosen.kind === "plugin" &&
              chosen.match.viewerKey === item.viewerKey;
            return (
              <Button
                key={item.viewerKey}
                onClick={() => handleSelect(item.viewerKey)}
                size="xs"
                type="button"
                variant={isSelected ? "secondary" : "ghost"}
              >
                {item.viewer.title}
              </Button>
            );
          })}
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {activeDescriptor ? (
          <PluginViewFrame
            canonicalId={activeDescriptor.canonicalId}
            className="h-full"
            csp={activeDescriptor.csp}
            displayMode="panel"
            entry={activeDescriptor.entry}
            fileTarget={{
              ...fileTarget,
              name,
              mediaType,
              ...(bytes === undefined ? {} : { bytes }),
            }}
            onCanActivate={() => active}
            onModelContextUpdated={onModelContextUpdated}
            onPrefillComposer={onPrefillComposer}
            permissions={activeDescriptor.permissions}
            serverKey={activeDescriptor.serverKey}
            sessionId={sessionId}
            title={activeDescriptor.title}
            trust={activeDescriptor.trust}
            viewId={activeDescriptor.viewId}
            viewKey={`${activeDescriptor.canonicalId}:${activeDescriptor.viewId}:${path}`}
          />
        ) : (
          children
        )}
      </div>
    </div>
  );
}
