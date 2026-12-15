/**
 * Protocol types and limits for versioned session Artifacts and Bot portfolios.
 *
 * Shared across `agent`, `server`, and `ui` so revision shapes, digests, and
 * size caps have one authority.
 */

/** Canonical Artifact presentation kinds recognized by the workbench. */
export const ARTIFACT_KINDS = [
  "image",
  "gallery",
  "html",
  "video",
  "markdown",
  "pdf",
  "csv",
  "office",
  "bundle",
  "file",
] as const;

export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

/** Maximum byte size of a single file inside one Artifact Revision (1 GiB). */
export const ARTIFACT_MAX_FILE_BYTES = 1024 * 1024 * 1024;

/** Maximum total byte size of one Artifact Revision (2 GiB). */
export const ARTIFACT_MAX_REVISION_BYTES = 2 * 1024 * 1024 * 1024;

/** Maximum number of files inside one Artifact Revision bundle. */
export const ARTIFACT_MAX_FILES = 200;

/** Allowed format for a session-scoped Artifact `key`. */
export const ARTIFACT_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,79}$/u;

/** Version of `@ui-sdk/web` hosted locally by the API server for interactive HTML Artifacts. */
export const ARTIFACT_UI_SDK_WEB_VERSION = "0.1.0-beta.25";

/** Local server-relative asset URLs for version-pinned `@ui-sdk/web` runtime files. */
export function artifactUiSdkWebUrls(
  version: string = ARTIFACT_UI_SDK_WEB_VERSION
): {
  readonly baseUrl: string;
  readonly scriptUrl: string;
  readonly styleUrl: string;
} {
  const root = `/api/artifact-assets/ui-sdk-web@${version}`;
  return {
    baseUrl: `${root}/web/`,
    scriptUrl: `${root}/web.js`,
    styleUrl: `${root}/web.css`,
  };
}

/** One immutable file stored inside an Artifact Revision. */
export interface ArtifactFileEntry {
  readonly relativePath: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly mediaType: string;
  readonly width?: number;
  readonly height?: number;
  /** Owning session directory for content-addressed bytes when carried across sessions. */
  readonly blobOwnerSessionId?: string;
}

/** One numbered immutable snapshot (`v1`, `v2`, ...) of an Artifact. */
export interface ArtifactRevision {
  readonly id: string;
  readonly artifactId: string;
  readonly sessionId: string;
  readonly revisionNumber: number;
  readonly turnId: string | null;
  readonly stepId: string | null;
  readonly toolCallId: string | null;
  readonly description: string | null;
  readonly entryPath: string | null;
  readonly sourcePath: string | null;
  readonly totalBytes: number;
  readonly fileCount: number;
  readonly files: readonly ArtifactFileEntry[];
  readonly createdAt: number;
}

/** Session Artifact header paired with its latest active revision. */
export interface ArtifactSummary {
  readonly id: string;
  readonly sessionId: string;
  readonly botId: string;
  readonly key: string;
  readonly title: string;
  readonly kind: ArtifactKind;
  readonly latestRevision: number;
  readonly archivedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly currentRevision: ArtifactRevision;
}

/** Full Artifact view including all active revisions in ascending order. */
export interface ArtifactDetail extends ArtifactSummary {
  readonly revisions: readonly ArtifactRevision[];
}

/** Lightweight Artifact pointer carried inside `TurnSummary` for `Artifact Strip`. */
export interface TurnArtifactSummary {
  readonly artifactId: string;
  readonly key: string;
  readonly revisionNumber: number;
  readonly title: string;
  readonly kind: ArtifactKind;
  readonly thumbPath?: string;
}

/** Structured Artifact summary attached to a Subagent `Completion Notice`. */
export interface SubagentArtifactSummary {
  readonly artifactId: string;
  readonly key: string;
  readonly revisionNumber: number;
  readonly title: string;
  readonly kind: ArtifactKind;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly sourcePath: string | null;
}

/** Bot-level portfolio item aggregating an Artifact with its source session metadata. */
export interface BotArtifactItem extends ArtifactSummary {
  readonly sessionTitle: string;
  readonly sessionKind: "main" | "subagent" | "side" | "automation";
}

/** Whether a string is a valid Artifact object SHA-256 digest (64 lower-case hex chars). */
export function isArtifactDigest(value: string): boolean {
  return /^[\da-f]{64}$/u.test(value);
}

/** Whether a string is a valid session-scoped Artifact `key`. */
export function isValidArtifactKey(value: string): boolean {
  return ARTIFACT_KEY_PATTERN.test(value);
}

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

const OFFICE_MEDIA_TYPES = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

/** Return the lowercase file extension (including leading dot) of a path. */
export function extensionOfPath(filepath: string): string {
  const clean = filepath.split("?")[0] ?? filepath;
  const slash = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  const dot = clean.lastIndexOf(".");
  if (dot <= slash) {
    return "";
  }
  return clean.slice(dot).toLowerCase();
}

/** Resolve a file path extension to a canonical MIME type (the single authority). */
export function mediaTypeOfPath(filepath: string): string {
  return MEDIA_TYPES[extensionOfPath(filepath)] ?? "application/octet-stream";
}

/** Infer the workbench presentation kind for one file from its path or MIME type. */
export function singleFileKindOf(
  filepath: string,
  mediaType = mediaTypeOfPath(filepath)
): ArtifactKind {
  if (mediaType.startsWith("image/")) {
    return "image";
  }
  if (mediaType.startsWith("text/html")) {
    return "html";
  }
  if (mediaType.startsWith("video/")) {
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
  if (OFFICE_MEDIA_TYPES.has(mediaType)) {
    return "office";
  }
  return "file";
}

/** Infer the workbench presentation kind from snapshotted files and an optional entry path. */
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
    return singleFileKindOf(file.relativePath, file.mediaType);
  }

  if (entryPath && singleFileKindOf(entryPath) === "html") {
    return "html";
  }

  if (files.every((file) => file.mediaType.startsWith("image/"))) {
    return "gallery";
  }

  return "bundle";
}

/** Map a workspace file path to the shared rich previewer kind, or `null` for plain/code view. */
export function workspacePreviewKindOf(
  filepath: string
): Extract<
  ArtifactKind,
  "image" | "video" | "markdown" | "pdf" | "csv" | "office"
> | null {
  const kind = singleFileKindOf(filepath);
  if (
    kind === "image" ||
    kind === "video" ||
    kind === "markdown" ||
    kind === "pdf" ||
    kind === "csv" ||
    kind === "office"
  ) {
    return kind;
  }
  return null;
}

/** Format a byte count for display in Artifact cards, toolbars, and tool output. */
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
