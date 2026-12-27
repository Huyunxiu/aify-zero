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

export interface PluginFileViewerCandidate {
  readonly canonicalId: string;
  readonly viewId: string;
  readonly title: string;
  readonly extensions: readonly string[];
  readonly mediaTypes?: readonly string[];
  readonly entry: string;
  readonly trust: "plugin" | "untrusted-content";
  readonly serverKey?: string;
  readonly permissions?: readonly string[];
}

export interface MatchedPluginFileViewer {
  readonly viewer: PluginFileViewerCandidate;
  readonly viewerKey: string;
  readonly matchedExtension?: string;
  readonly specificity: number;
}

/** Build a stable preference key for one Plugin `ui.fileViewers` descriptor. */
export function pluginFileViewerKey(
  viewer: Pick<PluginFileViewerCandidate, "canonicalId" | "viewId">
): string {
  return `${viewer.canonicalId}:${viewer.viewId}`;
}

function matchesMediaType(pattern: string, actualMime: string): boolean {
  const normPattern = baseMime(pattern);
  if (!normPattern || !actualMime) {
    return false;
  }
  if (normPattern === actualMime) {
    return true;
  }
  if (normPattern.endsWith("/*")) {
    const prefix = normPattern.slice(0, -1);
    return actualMime.startsWith(prefix);
  }
  return false;
}

/**
 * Match installed plugin `ui.fileViewers` against a file path and MIME type,
 * ranking longer compound extensions (such as `.slides.md`) ahead of shorter
 * extensions (`.md`) and MIME-only matches.
 */
export function matchPluginFileViewers(input: {
  readonly path: string;
  readonly mediaType?: string;
  readonly viewers: readonly PluginFileViewerCandidate[];
}): MatchedPluginFileViewer[] {
  const lowerPath = input.path.toLowerCase();
  const actualMime = baseMime(input.mediaType ?? mediaTypeOfPath(input.path));
  const matches: MatchedPluginFileViewer[] = [];

  for (const viewer of input.viewers) {
    let bestExt: string | undefined;
    for (const rawExt of viewer.extensions) {
      const normExt = rawExt.toLowerCase();
      if (
        normExt.startsWith(".") &&
        lowerPath.endsWith(normExt) &&
        (bestExt === undefined || normExt.length > bestExt.length)
      ) {
        bestExt = normExt;
      }
    }
    const mimeMatched =
      bestExt === undefined &&
      (viewer.mediaTypes ?? []).some((pattern) =>
        matchesMediaType(pattern, actualMime)
      );
    if (bestExt === undefined && !mimeMatched) {
      continue;
    }
    matches.push({
      viewer,
      viewerKey: pluginFileViewerKey(viewer),
      ...(bestExt === undefined ? {} : { matchedExtension: bestExt }),
      specificity: bestExt === undefined ? 0 : bestExt.length,
    });
  }

  return matches.toSorted((a, b) => {
    if (b.specificity !== a.specificity) {
      return b.specificity - a.specificity;
    }
    return a.viewerKey.localeCompare(b.viewerKey);
  });
}

/**
 * Pick the default active viewer between the kernel built-in previewer and
 * matching plugin `ui.fileViewers`.
 *
 * - Explicit user preference (`"builtin"` or a matching plugin key) wins.
 * - Otherwise, when built-in only offers `"file-card"` or `"code"`, prefer the
 *   highest-specificity matching plugin viewer.
 * - When built-in has a dedicated preview (`image`, `audio`, `video`, `pdf`,
 *   `markdown`, `table`, `static-html`), keep built-in as default while letting
 *   the Operator switch via "Open with...".
 */
export function selectDefaultFileViewer(input: {
  readonly builtIn: ResolvedFileViewer;
  readonly matchingPlugins: readonly MatchedPluginFileViewer[];
  readonly preferredKey?: string | null;
}):
  | { readonly kind: "builtin" }
  | { readonly kind: "plugin"; readonly match: MatchedPluginFileViewer } {
  if (input.preferredKey === "builtin") {
    return { kind: "builtin" };
  }
  if (input.preferredKey) {
    const preferred = input.matchingPlugins.find(
      (m) => m.viewerKey === input.preferredKey
    );
    if (preferred) {
      return { kind: "plugin", match: preferred };
    }
  }
  const [firstPlugin] = input.matchingPlugins;
  if (
    firstPlugin &&
    (input.builtIn.viewer === "file-card" || input.builtIn.viewer === "code")
  ) {
    return { kind: "plugin", match: firstPlugin };
  }
  return { kind: "builtin" };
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
