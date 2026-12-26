import { mediaTypeOfPath, resolveFileViewer } from "@workspace/agent-client";
import type {
  DeliverableFileEntry,
  DeliverableKind,
} from "@workspace/agent-client";
import { fileNameOf } from "@workspace/ui/lib/workspace-path";

import { AudioPreview } from "./audio-preview";
import { CsvPreview } from "./csv-preview";
import { FileCardPreview } from "./file-card-preview";
import { HtmlPreview } from "./html-preview";
import type { StaticHtmlSource } from "./html-preview";
import { ImageGalleryPreview } from "./image-gallery-preview";
import { MarkdownPreview } from "./markdown-preview";
import { PdfPreview } from "./pdf-preview";
import { ArtifactSourceView, useArtifactTextSource } from "./source-view";
import { VideoPreview } from "./video-preview";

export type FileViewerProps = {
  readonly kind?: DeliverableKind;
  readonly title: string;
  readonly files: readonly DeliverableFileEntry[];
  readonly entryPath: string | null;
  readonly totalBytes: number;
  readonly fileCount: number;
  readonly description?: string | null;
  readonly buildFileUrl: (
    relativePath: string,
    options?: { readonly download?: boolean }
  ) => string;
  readonly localEntryPath?: string;
  readonly onOpenExternal?: () => void;
  readonly mode: "preview" | "source";
  readonly reloadKey?: number;
  readonly text?: string;
  /** Optional Sandbox Proxy binding for read-only static HTML files. */
  readonly staticHtmlSource?: StaticHtmlSource;
};

function CodeFilePreview({
  url,
  filename,
  text,
}: {
  readonly url: string;
  readonly filename: string;
  readonly text?: string;
}) {
  const source = useArtifactTextSource({ url, text });
  return (
    <ArtifactSourceView
      content={source.content}
      filename={filename}
      id={url}
      isError={source.isError}
      isPending={source.isPending}
    />
  );
}

/** Return whether a file supports toggling between rendered preview and raw source. */
export function supportsFileSourceToggle(input: {
  readonly path: string;
  readonly mediaType?: string;
  readonly files?: readonly Pick<
    DeliverableFileEntry,
    "relativePath" | "mediaType"
  >[];
  readonly entryPath?: string | null;
}): boolean {
  return resolveFileViewer(input).supportsSourceToggle;
}

/**
 * Unified read-only File Viewer dispatched strictly by Extension/MIME via
 * `resolveFileViewer` from `@workspace/agent-client`.
 *
 * Shared by kernel Deliverables (`Outputs`) and `Files View`.
 */
export function FileViewer({
  kind = "file",
  title,
  files,
  entryPath,
  totalBytes,
  fileCount,
  description,
  buildFileUrl,
  localEntryPath,
  onOpenExternal,
  mode,
  reloadKey = 0,
  text,
  staticHtmlSource,
}: FileViewerProps) {
  const primary =
    (entryPath ? files.find((f) => f.relativePath === entryPath) : undefined) ??
    files[0];
  const relPath = primary?.relativePath ?? entryPath ?? title;
  const filename = fileNameOf(relPath) || title;
  const mediaType = primary?.mediaType ?? mediaTypeOfPath(relPath);
  const url = buildFileUrl(relPath);
  const downloadUrl = buildFileUrl(relPath, { download: true });

  const resolved = resolveFileViewer({
    path: relPath,
    mediaType,
    files,
    entryPath,
  });

  switch (resolved.viewer) {
    case "image": {
      return (
        <ImageGalleryPreview
          buildFileUrl={(path) => buildFileUrl(path)}
          files={files}
          initialPath={entryPath}
        />
      );
    }
    case "audio": {
      return <AudioPreview title={title} url={url} />;
    }
    case "video": {
      return <VideoPreview title={title} url={url} />;
    }
    case "pdf": {
      return <PdfPreview title={title} url={url} />;
    }
    case "markdown": {
      return (
        <MarkdownPreview
          filename={filename}
          mode={mode}
          text={text}
          url={url}
        />
      );
    }
    case "table": {
      return (
        <CsvPreview
          delimiter={resolved.delimiter ?? ","}
          filename={filename}
          mode={mode}
          text={text}
          url={url}
        />
      );
    }
    case "static-html": {
      return (
        <HtmlPreview
          filename={filename}
          mode={mode}
          reloadKey={reloadKey}
          sandboxSource={staticHtmlSource}
          text={text}
          title={title}
          url={url}
        />
      );
    }
    case "code": {
      return <CodeFilePreview filename={filename} text={text} url={url} />;
    }
    case "file-card": {
      return (
        <FileCardPreview
          description={description}
          downloadUrl={downloadUrl}
          fileCount={fileCount}
          filename={filename}
          kind={kind}
          localPath={localEntryPath}
          onOpenExternal={onOpenExternal}
          title={title}
          totalBytes={totalBytes}
        />
      );
    }
    default: {
      const unhandled: never = resolved.viewer;
      return unhandled;
    }
  }
}
