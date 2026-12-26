/**
 * Protocol types and limits for always-on kernel Deliverables (`Outputs`).
 *
 * Uses 9 stable OS-aligned categories for icons and filtering, while read-only
 * previewers dispatch by file extension and MIME type via `viewer-registry.ts`.
 */

/** Nine stable OS-aligned Deliverable categories. */
export const DELIVERABLE_KINDS = [
  "image",
  "audio",
  "video",
  "document",
  "spreadsheet",
  "presentation",
  "code",
  "bundle",
  "file",
] as const;

export type DeliverableKind = (typeof DELIVERABLE_KINDS)[number];

/** Maximum byte size of a single file inside one Deliverable revision (1 GiB). */
export const DELIVERABLE_MAX_FILE_BYTES = 1024 * 1024 * 1024;

/** Maximum total byte size of one Deliverable revision (2 GiB). */
export const DELIVERABLE_MAX_REVISION_BYTES = 2 * 1024 * 1024 * 1024;

/** Maximum number of files inside one Deliverable revision bundle. */
export const DELIVERABLE_MAX_FILES = 200;

/** Allowed format for a session-scoped Deliverable `key`. */
export const DELIVERABLE_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,79}$/u;

/** Kernel tool name for presenting static session Deliverables. */
export const DELIVERABLE_TOOL_NAME = "present-deliverable";

/** One immutable file stored inside a Deliverable revision. */
export interface DeliverableFileEntry {
  readonly relativePath: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly mediaType: string;
  readonly width?: number;
  readonly height?: number;
  /** Owning session directory for content-addressed bytes when carried across sessions. */
  readonly blobOwnerSessionId?: string;
}

/** One numbered immutable snapshot (`v1`, `v2`, ...) of a Deliverable. */
export interface DeliverableRevision {
  readonly id: string;
  readonly deliverableId: string;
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
  readonly files: readonly DeliverableFileEntry[];
  readonly createdAt: number;
}

/** Session Deliverable header paired with its latest active revision. */
export interface DeliverableSummary {
  readonly id: string;
  readonly sessionId: string;
  readonly botId: string;
  readonly key: string;
  readonly title: string;
  readonly kind: DeliverableKind;
  readonly latestRevision: number;
  readonly archivedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly currentRevision: DeliverableRevision;
}

/** Full Deliverable view including all active revisions in ascending order. */
export interface DeliverableDetail extends DeliverableSummary {
  readonly revisions: readonly DeliverableRevision[];
}

/** Lightweight Deliverable pointer carried inside `TurnSummary` for `Output Strip`. */
export interface TurnDeliverableSummary {
  readonly deliverableId: string;
  readonly key: string;
  readonly revisionNumber: number;
  readonly title: string;
  readonly kind: DeliverableKind;
  readonly thumbPath?: string;
}

/** Structured Deliverable summary attached to a Subagent `Completion Notice`. */
export interface SubagentDeliverableSummary {
  readonly deliverableId: string;
  readonly key: string;
  readonly revisionNumber: number;
  readonly title: string;
  readonly kind: DeliverableKind;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly sourcePath: string | null;
}

/** Whether a string is a valid Deliverable object SHA-256 digest (64 lower-case hex chars). */
export function isDeliverableDigest(value: string): boolean {
  return /^[\da-f]{64}$/u.test(value);
}

/** Whether a string is a valid session-scoped Deliverable `key`. */
export function isValidDeliverableKey(value: string): boolean {
  return DELIVERABLE_KEY_PATTERN.test(value);
}

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  ".aac": "audio/aac",
  ".avif": "image/avif",
  ".bash": "text/x-shellscript; charset=utf-8",
  ".bmp": "image/bmp",
  ".c": "text/x-c; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".cpp": "text/x-c++; charset=utf-8",
  ".cs": "text/x-csharp; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".doc": "application/msword",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".env": "text/plain; charset=utf-8",
  ".epub": "application/epub+zip",
  ".flac": "audio/flac",
  ".gif": "image/gif",
  ".go": "text/x-go; charset=utf-8",
  ".graphql": "application/graphql; charset=utf-8",
  ".h": "text/x-c; charset=utf-8",
  ".hpp": "text/x-c++; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".ini": "text/plain; charset=utf-8",
  ".java": "text/x-java; charset=utf-8",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsx": "text/javascript; charset=utf-8",
  ".key": "application/vnd.apple.keynote",
  ".kt": "text/x-kotlin; charset=utf-8",
  ".less": "text/x-less; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".m4a": "audio/mp4",
  ".m4v": "video/mp4",
  ".markdown": "text/markdown; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".numbers": "application/vnd.apple.numbers",
  ".odp": "application/vnd.oasis.opendocument.presentation",
  ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ogg": "audio/ogg",
  ".opus": "audio/opus",
  ".pdf": "application/pdf",
  ".php": "text/x-php; charset=utf-8",
  ".png": "image/png",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".proto": "text/plain; charset=utf-8",
  ".py": "text/x-python; charset=utf-8",
  ".rb": "text/x-ruby; charset=utf-8",
  ".rs": "text/x-rust; charset=utf-8",
  ".rtf": "application/rtf",
  ".scss": "text/x-scss; charset=utf-8",
  ".sh": "text/x-shellscript; charset=utf-8",
  ".sql": "application/sql; charset=utf-8",
  ".svg": "image/svg+xml",
  ".swift": "text/x-swift; charset=utf-8",
  ".toml": "application/toml; charset=utf-8",
  ".ts": "text/typescript; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".tsx": "text/typescript; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".wav": "audio/wav",
  ".weba": "audio/webm",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xml": "application/xml; charset=utf-8",
  ".yaml": "application/yaml; charset=utf-8",
  ".yml": "application/yaml; charset=utf-8",
  ".zsh": "text/x-shellscript; charset=utf-8",
};

const DOCUMENT_MEDIA_TYPES = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.oasis.opendocument.text",
  "application/rtf",
  "application/epub+zip",
]);

const SPREADSHEET_MEDIA_TYPES = new Set([
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.apple.numbers",
]);

const PRESENTATION_MEDIA_TYPES = new Set([
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.presentation",
  "application/vnd.apple.keynote",
]);

export const CODE_TEXT_EXTENSIONS = new Set([
  ".bash",
  ".c",
  ".cjs",
  ".cpp",
  ".cs",
  ".css",
  ".env",
  ".go",
  ".graphql",
  ".h",
  ".hpp",
  ".ini",
  ".java",
  ".js",
  ".json",
  ".jsx",
  ".kt",
  ".less",
  ".log",
  ".mjs",
  ".php",
  ".proto",
  ".py",
  ".rb",
  ".rs",
  ".scss",
  ".sh",
  ".sql",
  ".swift",
  ".toml",
  ".ts",
  ".tsx",
  ".txt",
  ".xml",
  ".yaml",
  ".yml",
  ".zsh",
]);

function baseMediaType(mediaType: string): string {
  return mediaType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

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

/** Infer the OS-aligned Deliverable category for one file from its path or MIME type. */
export function singleFileDeliverableKindOf(
  filepath: string,
  mediaType = mediaTypeOfPath(filepath)
): DeliverableKind {
  const mime = baseMediaType(mediaType);
  const ext = extensionOfPath(filepath);

  if (mime.startsWith("image/")) {
    return "image";
  }
  if (mime.startsWith("audio/")) {
    return "audio";
  }
  if (mime.startsWith("video/")) {
    return "video";
  }
  if (
    mime === "text/html" ||
    mime === "text/markdown" ||
    DOCUMENT_MEDIA_TYPES.has(mime) ||
    ext === ".html" ||
    ext === ".htm" ||
    ext === ".md" ||
    ext === ".markdown"
  ) {
    return "document";
  }
  if (
    mime === "text/csv" ||
    mime === "text/tab-separated-values" ||
    SPREADSHEET_MEDIA_TYPES.has(mime) ||
    ext === ".csv" ||
    ext === ".tsv"
  ) {
    return "spreadsheet";
  }
  if (PRESENTATION_MEDIA_TYPES.has(mime)) {
    return "presentation";
  }
  if (
    CODE_TEXT_EXTENSIONS.has(ext) ||
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/yaml" ||
    mime === "application/toml" ||
    mime === "application/sql" ||
    mime === "application/graphql"
  ) {
    return "code";
  }
  return "file";
}

/** Infer the OS-aligned Deliverable category from snapshotted files and an optional entry path. */
export function inferDeliverableKind(
  files: readonly Pick<DeliverableFileEntry, "relativePath" | "mediaType">[],
  entryPath?: string | null
): DeliverableKind {
  if (files.length === 0) {
    return "file";
  }

  if (files.length === 1) {
    const [file] = files;
    if (!file) {
      return "file";
    }
    return singleFileDeliverableKindOf(file.relativePath, file.mediaType);
  }

  if (entryPath && singleFileDeliverableKindOf(entryPath) === "document") {
    return "document";
  }

  if (
    files.every((file) => baseMediaType(file.mediaType).startsWith("image/"))
  ) {
    return "image";
  }

  return "bundle";
}

const VALID_DELIVERABLE_KINDS = new Set<string>(DELIVERABLE_KINDS);

/** Normalize any stored legacy Artifact kind string into one of the 9 OS Deliverable kinds. */
export function normalizeDeliverableKind(
  rawKind: string,
  files: readonly Pick<
    DeliverableFileEntry,
    "relativePath" | "mediaType"
  >[] = [],
  entryPath?: string | null
): DeliverableKind {
  if (VALID_DELIVERABLE_KINDS.has(rawKind)) {
    return rawKind as DeliverableKind;
  }
  switch (rawKind) {
    case "gallery": {
      return "image";
    }
    case "html":
    case "markdown":
    case "pdf": {
      return "document";
    }
    case "csv": {
      return "spreadsheet";
    }
    case "office": {
      const target =
        (entryPath
          ? files.find((file) => file.relativePath === entryPath)
          : undefined) ?? files[0];
      if (target) {
        const inferred = singleFileDeliverableKindOf(
          target.relativePath,
          target.mediaType
        );
        if (
          inferred === "document" ||
          inferred === "spreadsheet" ||
          inferred === "presentation"
        ) {
          return inferred;
        }
      }
      return "document";
    }
    default: {
      return inferDeliverableKind(files, entryPath);
    }
  }
}

/** Format a byte count for display in Output cards, toolbars, and tool output. */
export function formatDeliverableBytes(bytes: number): string {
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
