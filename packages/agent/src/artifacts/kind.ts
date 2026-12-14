import { extname } from "node:path";

import type { ArtifactFileEntry, ArtifactKind } from "@workspace/agent-client";

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".css": "text/css; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".gif": "image/gif",
  ".htm": "text/html; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsx": "text/javascript; charset=utf-8",
  ".m4v": "video/mp4",
  ".markdown": "text/markdown; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".mov": "video/quicktime",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".svg": "image/svg+xml",
  ".ts": "text/plain; charset=utf-8",
  ".tsx": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xml": "application/xml; charset=utf-8",
  ".yaml": "text/plain; charset=utf-8",
  ".yml": "text/plain; charset=utf-8",
};

const OFFICE_EXTENSIONS = new Set([".docx", ".pptx", ".xlsx"]);

/** Resolve a file path extension to a canonical MIME type. */
export function mediaTypeOfPath(filepath: string): string {
  return (
    MEDIA_TYPES[extname(filepath).toLowerCase()] ?? "application/octet-stream"
  );
}

function isHtmlPath(path: string): boolean {
  const ext = extname(path).toLowerCase();
  return ext === ".html" || ext === ".htm";
}

function isImageMime(mediaType: string): boolean {
  return mediaType.startsWith("image/");
}

function isVideoMime(mediaType: string): boolean {
  return mediaType.startsWith("video/");
}

/** Infer the workbench presentation kind from the snapshotted files and entry path. */
export function inferArtifactKind(
  files: readonly ArtifactFileEntry[],
  entryPath?: string | null
): ArtifactKind {
  if (files.length === 0) {
    return "file";
  }

  if (files.length === 1) {
    const [file] = files;
    if (!file) {
      return "file";
    }
    const { mediaType, relativePath } = file;
    if (isImageMime(mediaType)) {
      return "image";
    }
    if (mediaType.startsWith("text/html") || isHtmlPath(relativePath)) {
      return "html";
    }
    if (isVideoMime(mediaType)) {
      return "video";
    }
    if (mediaType.startsWith("text/markdown")) {
      return "markdown";
    }
    if (mediaType === "application/pdf") {
      return "pdf";
    }
    if (mediaType.startsWith("text/csv")) {
      return "csv";
    }
    if (OFFICE_EXTENSIONS.has(extname(relativePath).toLowerCase())) {
      return "office";
    }
    return "file";
  }

  if (entryPath && isHtmlPath(entryPath)) {
    return "html";
  }

  if (files.every((file) => isImageMime(file.mediaType))) {
    return "gallery";
  }

  return "bundle";
}
