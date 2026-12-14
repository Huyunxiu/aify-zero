import type { ArtifactFileEntry, ArtifactKind } from "@workspace/agent-client";

const IMAGE_EXTENSIONS = new Set([
  ".avif",
  ".bmp",
  ".gif",
  ".ico",
  ".jpeg",
  ".jpg",
  ".png",
  ".svg",
  ".webp",
]);
const VIDEO_EXTENSIONS = new Set([".m4v", ".mov", ".mp4", ".webm"]);
const MARKDOWN_EXTENSIONS = new Set([".markdown", ".md"]);
const CSV_EXTENSIONS = new Set([".csv"]);
const PDF_EXTENSIONS = new Set([".pdf"]);
const OFFICE_EXTENSIONS = new Set([".docx", ".pptx", ".xlsx"]);

/** Format a byte count for display in Artifact cards and toolbars. */
export function formatArtifactBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Build the server URL for one file inside a snapshotted Artifact Revision. */
export function artifactFileUrl(
  sessionId: string,
  revisionId: string,
  relativePath: string,
  options?: { readonly download?: boolean }
): string {
  const base =
    typeof document !== "undefined" ? document.baseURI : "http://localhost/";
  const encodedPath = relativePath
    .split("/")
    .filter((segment) => segment !== "")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const url = new URL(
    `api/artifact/${encodeURIComponent(sessionId)}/${encodeURIComponent(revisionId)}/${encodedPath}`,
    base
  );
  if (options?.download) {
    url.searchParams.set("download", "1");
  }
  return url.href;
}

/** Return the lowercase file extension (including dot) of a path. */
export function extensionOfPath(filepath: string): string {
  const clean = filepath.split("?")[0] ?? filepath;
  const dot = clean.lastIndexOf(".");
  if (dot === -1) {
    return "";
  }
  return clean.slice(dot).toLowerCase();
}

/** Infer whether a workspace file path can use one of the shared media/doc previewers. */
export function workspacePreviewKindOf(
  filepath: string
): Extract<
  ArtifactKind,
  "image" | "video" | "markdown" | "pdf" | "csv" | "office"
> | null {
  const ext = extensionOfPath(filepath);
  if (IMAGE_EXTENSIONS.has(ext)) {
    return "image";
  }
  if (VIDEO_EXTENSIONS.has(ext)) {
    return "video";
  }
  if (MARKDOWN_EXTENSIONS.has(ext)) {
    return "markdown";
  }
  if (CSV_EXTENSIONS.has(ext)) {
    return "csv";
  }
  if (PDF_EXTENSIONS.has(ext)) {
    return "pdf";
  }
  if (OFFICE_EXTENSIONS.has(ext)) {
    return "office";
  }
  return null;
}

/** Pick the primary entry file for a revision. */
export function primaryArtifactFile(
  files: readonly ArtifactFileEntry[],
  entryPath: string | null
): ArtifactFileEntry | undefined {
  if (entryPath !== null) {
    const exact = files.find((file) => file.relativePath === entryPath);
    if (exact) {
      return exact;
    }
  }
  return files[0];
}
