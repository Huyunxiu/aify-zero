import type { ArtifactFileEntry, ArtifactKind } from "@workspace/agent-client";
import { fileNameOf } from "@workspace/ui/lib/workspace-path";

import { primaryArtifactFile } from "./artifact-url";
import { CsvPreview } from "./csv-preview";
import { FileCardPreview } from "./file-card-preview";
import { HtmlPreview } from "./html-preview";
import { ImageGalleryPreview } from "./image-gallery-preview";
import { MarkdownPreview } from "./markdown-preview";
import { PdfPreview } from "./pdf-preview";
import { VideoPreview } from "./video-preview";

export type ArtifactPreviewProps = {
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly files: readonly ArtifactFileEntry[];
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
  /** URL the HTML frame loads. The toolbar may display a different HTTP address. */
  readonly htmlPreviewUrl?: string;
};

/** Return whether an Artifact kind supports toggling between rendered preview and source code. */
export function supportsSourceToggle(kind: ArtifactKind): boolean {
  return kind === "html" || kind === "markdown" || kind === "csv";
}

/** Unified format-dispatched previewer shared by Artifacts View, Bot Portfolio, and Files View. */
export function ArtifactPreview({
  kind,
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
  htmlPreviewUrl,
}: ArtifactPreviewProps) {
  const primary = primaryArtifactFile(files, entryPath);
  const relPath = primary?.relativePath ?? title;
  const filename = fileNameOf(relPath) || title;
  const url = htmlPreviewUrl ?? buildFileUrl(relPath);
  const downloadUrl = buildFileUrl(relPath, { download: true });

  switch (kind) {
    case "image":
    case "gallery": {
      return (
        <ImageGalleryPreview
          buildFileUrl={(path) => buildFileUrl(path)}
          files={files}
          initialPath={entryPath}
        />
      );
    }
    case "html": {
      return (
        <HtmlPreview
          filename={filename}
          mode={mode}
          reloadKey={reloadKey}
          text={text}
          title={title}
          url={url}
        />
      );
    }
    case "video": {
      return <VideoPreview title={title} url={url} />;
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
    case "pdf": {
      return <PdfPreview title={title} url={url} />;
    }
    case "csv": {
      return (
        <CsvPreview filename={filename} mode={mode} text={text} url={url} />
      );
    }
    case "office":
    case "bundle":
    case "file": {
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
      const unhandled: never = kind;
      return unhandled;
    }
  }
}
