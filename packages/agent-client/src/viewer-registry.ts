/**
 * Unified Extension/MIME Viewer Registry shared by kernel Deliverables (`Outputs`)
 * and `Files View`.
 *
 * Categories (`DeliverableKind`) drive icons and filtering; viewer dispatch reads
 * only file extension and MIME type so adding viewers or plugin `ui.fileViewers`
 * never mutates core kind enums.
 */
import {
  CODE_TEXT_EXTENSIONS,
  extensionOfPath,
  mediaTypeOfPath,
} from "./deliverable";
import type { DeliverableFileEntry } from "./deliverable";

export type BuiltInFileViewerId =
  | "image"
  | "audio"
  | "video"
  | "pdf"
  | "markdown"
  | "table"
  | "static-html"
  | "code"
  | "file-card";

export interface ResolvedFileViewer {
  readonly viewer: BuiltInFileViewerId;
  readonly supportsSourceToggle: boolean;
  readonly isGallery?: boolean;
  readonly delimiter?: "," | "\t";
}

function baseMime(mediaType: string): string {
  return mediaType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

/** Resolve the built-in read-only previewer for a single file or Deliverable bundle. */
export function resolveFileViewer(input: {
  readonly path: string;
  readonly mediaType?: string;
  readonly files?: readonly Pick<
    DeliverableFileEntry,
    "relativePath" | "mediaType"
  >[];
  readonly entryPath?: string | null;
}): ResolvedFileViewer {
  const files = input.files ?? [];
  if (
    files.length > 1 &&
    files.every((file) => baseMime(file.mediaType).startsWith("image/"))
  ) {
    return {
      viewer: "image",
      supportsSourceToggle: false,
      isGallery: true,
    };
  }

  const targetPath =
    (input.entryPath && files.length > 1 ? input.entryPath : undefined) ??
    input.path;
  const ext = extensionOfPath(targetPath);
  const mime = baseMime(input.mediaType ?? mediaTypeOfPath(targetPath));

  if (
    files.length > 1 &&
    mime !== "text/html" &&
    ext !== ".html" &&
    ext !== ".htm"
  ) {
    return { viewer: "file-card", supportsSourceToggle: false };
  }

  if (mime.startsWith("image/")) {
    return {
      viewer: "image",
      supportsSourceToggle: false,
      isGallery: false,
    };
  }
  if (mime.startsWith("audio/")) {
    return { viewer: "audio", supportsSourceToggle: false };
  }
  if (mime.startsWith("video/")) {
    return { viewer: "video", supportsSourceToggle: false };
  }
  if (mime === "application/pdf" || ext === ".pdf") {
    return { viewer: "pdf", supportsSourceToggle: false };
  }
  if (mime === "text/markdown" || ext === ".md" || ext === ".markdown") {
    return { viewer: "markdown", supportsSourceToggle: true };
  }
  if (
    mime === "text/csv" ||
    mime === "text/tab-separated-values" ||
    ext === ".csv" ||
    ext === ".tsv"
  ) {
    const isTsv = mime === "text/tab-separated-values" || ext === ".tsv";
    return {
      viewer: "table",
      delimiter: isTsv ? "\t" : ",",
      supportsSourceToggle: true,
    };
  }
  if (mime === "text/html" || ext === ".html" || ext === ".htm") {
    return { viewer: "static-html", supportsSourceToggle: true };
  }
  if (
    CODE_TEXT_EXTENSIONS.has(ext) ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/yaml" ||
    mime === "application/toml" ||
    mime === "application/sql" ||
    mime === "application/graphql" ||
    mime === "text/plain"
  ) {
    return { viewer: "code", supportsSourceToggle: false };
  }
  return { viewer: "file-card", supportsSourceToggle: false };
}
