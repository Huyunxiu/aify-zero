import path from "node:path";

import type {
  ExternalOpenQuery,
  ExternalOpenTargetKind,
} from "@workspace/shared/desktop-open";

const MACOS_EXECUTABLE_BUNDLE_EXTENSIONS = new Set([
  ".action",
  ".app",
  ".mpkg",
  ".pkg",
  ".workflow",
]);

const BINARY_EXECUTABLE_EXTENSIONS = new Set([
  ...MACOS_EXECUTABLE_BUNDLE_EXTENSIONS,
  ".apk",
  ".appimage",
  ".appx",
  ".bin",
  ".deb",
  ".dll",
  ".dmg",
  ".dylib",
  ".elf",
  ".exe",
  ".hta",
  ".jar",
  ".lnk",
  ".msi",
  ".msix",
  ".pif",
  ".rpm",
  ".run",
  ".scr",
  ".so",
  ".vbe",
  ".vbs",
  ".wsf",
]);

const SCRIPT_EXECUTABLE_EXTENSIONS = new Set([
  ".bash",
  ".bat",
  ".cmd",
  ".command",
  ".csh",
  ".fish",
  ".ksh",
  ".ps1",
  ".psd1",
  ".psm1",
  ".sh",
  ".tool",
  ".zsh",
]);

/**
 * Extensions that macOS LaunchServices misclassifies (for example, `.ts` maps
 * to MPEG-2 Transport Stream video) and must query source/text UTIs only.
 */
const MACOS_MISCLASSIFIED_CODE_EXTENSIONS = new Set([
  ".cts",
  ".mts",
  ".ts",
  ".tsx",
]);

const CODE_OR_TEXT_EXTENSIONS = new Set([
  ".astro",
  ".c",
  ".cc",
  ".cfg",
  ".cjs",
  ".conf",
  ".cpp",
  ".css",
  ".csv",
  ".cts",
  ".env",
  ".go",
  ".gql",
  ".graphql",
  ".h",
  ".hcl",
  ".hpp",
  ".htm",
  ".html",
  ".ini",
  ".java",
  ".js",
  ".json",
  ".json5",
  ".jsonc",
  ".jsx",
  ".kt",
  ".kts",
  ".less",
  ".lock",
  ".log",
  ".lua",
  ".md",
  ".mdx",
  ".mjs",
  ".mts",
  ".php",
  ".prisma",
  ".py",
  ".rb",
  ".rs",
  ".sass",
  ".scss",
  ".sql",
  ".svelte",
  ".swift",
  ".tf",
  ".toml",
  ".ts",
  ".tsv",
  ".tsx",
  ".txt",
  ".vue",
  ".xml",
  ".yaml",
  ".yml",
  ".zig",
]);

const EXTENSIONLESS_TEXT_NAMES = new Set([
  "authors",
  "brewfile",
  "changelog",
  "codeowners",
  "containerfile",
  "copying",
  "dockerfile",
  "gemfile",
  "gnumakefile",
  "justfile",
  "license",
  "makefile",
  "notice",
  "podfile",
  "procfile",
  "rakefile",
  "readme",
  "vagrantfile",
]);

export interface ClassifiedExternalOpenTarget {
  readonly kind: ExternalOpenTargetKind;
  /** Normalized extension with leading dot (e.g. `.md`), or null when absent. */
  readonly extension: string | null;
  /** Explicit macOS UTIs to query in addition to or instead of the extension. */
  readonly utiCandidates: readonly string[];
  /** Skip raw extension UTI lookup when macOS maps it to the wrong content type. */
  readonly skipExtensionLookup: boolean;
  /** True when the target is an executable, script, or installer. */
  readonly isExecutable: boolean;
  /** True when editors should be prioritized and safe for script inspection. */
  readonly isCodeOrText: boolean;
  /** Stable preference storage key for remembering the last-used app. */
  readonly preferenceKey: string;
}

function normalizedBaseName(filename: string): string {
  const trimmed = filename.trim().replace(/[\\/]+$/, "");
  return path.posix.basename(trimmed.replaceAll("\\", "/"));
}

function extractExtension(baseName: string): string | null {
  if (baseName === "" || baseName === "." || baseName === "..") {
    return null;
  }
  const lastDot = baseName.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === baseName.length - 1) {
    return null;
  }
  return baseName.slice(lastDot).toLowerCase();
}

function isDotfileConfig(baseName: string): boolean {
  const lower = baseName.toLowerCase();
  if (!lower.startsWith(".") || lower.length <= 1) {
    return false;
  }
  return (
    lower === ".env" || lower.startsWith(".env.") || !lower.includes(".", 1)
  );
}

/** Whether a directory path represents an executable macOS bundle package. */
export function isMacOsExecutableBundle(filename: string): boolean {
  const ext = extractExtension(normalizedBaseName(filename));
  return ext !== null && MACOS_EXECUTABLE_BUNDLE_EXTENSIONS.has(ext);
}

/** Classify a file or directory descriptor for OS discovery and safety checks. */
export function classifyExternalOpenTarget(
  query: ExternalOpenQuery
): ClassifiedExternalOpenTarget {
  if (query.kind === "directory") {
    return {
      kind: "directory",
      extension: null,
      // Query both `public.folder` (Finder/editors) and `public.directory` (terminals).
      utiCandidates: ["public.folder", "public.directory"],
      skipExtensionLookup: true,
      isExecutable: false,
      isCodeOrText: false,
      preferenceKey: "directory",
    };
  }

  const baseName = normalizedBaseName(query.filename);
  const lowerBase = baseName.toLowerCase();
  const dotfileConfig = isDotfileConfig(baseName);
  const extension = dotfileConfig ? null : extractExtension(baseName);
  const mediaType = query.mediaType?.split(";")[0]?.trim().toLowerCase();
  const hasTextMediaType =
    mediaType !== undefined &&
    (mediaType.startsWith("text/") ||
      mediaType === "application/json" ||
      mediaType === "application/xml" ||
      mediaType === "application/javascript" ||
      mediaType === "application/typescript");

  if (extension !== null && BINARY_EXECUTABLE_EXTENSIONS.has(extension)) {
    return {
      kind: "file",
      extension,
      utiCandidates: [],
      skipExtensionLookup: true,
      isExecutable: true,
      isCodeOrText: false,
      preferenceKey: `ext:${extension}`,
    };
  }

  if (extension !== null && SCRIPT_EXECUTABLE_EXTENSIONS.has(extension)) {
    return {
      kind: "file",
      extension,
      utiCandidates: ["public.source-code", "public.plain-text"],
      skipExtensionLookup: true,
      isExecutable: true,
      isCodeOrText: true,
      preferenceKey: `ext:${extension}`,
    };
  }

  if (
    extension !== null &&
    MACOS_MISCLASSIFIED_CODE_EXTENSIONS.has(extension)
  ) {
    return {
      kind: "file",
      extension,
      utiCandidates: ["public.source-code", "public.plain-text"],
      skipExtensionLookup: true,
      isExecutable: false,
      isCodeOrText: true,
      preferenceKey: `ext:${extension}`,
    };
  }

  if (extension === null) {
    const knownText =
      dotfileConfig ||
      EXTENSIONLESS_TEXT_NAMES.has(lowerBase) ||
      hasTextMediaType;
    return {
      kind: "file",
      extension: null,
      utiCandidates: knownText
        ? ["public.plain-text", "public.source-code"]
        : ["public.plain-text"],
      skipExtensionLookup: true,
      isExecutable: false,
      isCodeOrText: knownText,
      preferenceKey: "text",
    };
  }

  const isCodeOrText =
    CODE_OR_TEXT_EXTENSIONS.has(extension) || hasTextMediaType;
  const utiCandidates = isCodeOrText
    ? ["public.source-code", "public.plain-text"]
    : [];

  return {
    kind: "file",
    extension,
    utiCandidates,
    skipExtensionLookup: false,
    isExecutable: false,
    isCodeOrText,
    preferenceKey: `ext:${extension}`,
  };
}
