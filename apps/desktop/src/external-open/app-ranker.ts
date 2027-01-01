import type { ExternalOpenTargetKind } from "@workspace/shared/desktop-open";

export interface RawDiscoveredApp {
  readonly id: string;
  readonly name: string;
  readonly appPath: string;
  readonly bundleId?: string;
  readonly iconDataUrl?: string;
  readonly isDefault: boolean;
}

export interface RankedDiscoveredApp extends RawDiscoveredApp {
  readonly category: "primary" | "other";
}

export interface RankDiscoveredAppsOptions {
  readonly kind: ExternalOpenTargetKind;
  readonly isCodeOrText: boolean;
  readonly primaryLimit?: number;
}

const DEFAULT_PRIMARY_LIMIT = 6;
const CURSOR_MACOS_BUNDLE_ID = "com.todesktop.230313mzl4w4u92";

const IGNORED_PATH_PATTERNS = [
  "/DerivedData/",
  "/.Trash/",
  "/Library/Caches/",
  "/private/var/folders/",
  "/tmp/",
  "/Temp/",
];

const CODE_EDITOR_PRIORITY = new Map<string, number>([
  [CURSOR_MACOS_BUNDLE_ID, 10],
  ["com.todesktop.cursor", 10],
  ["com.microsoft.vscode", 20],
  ["com.microsoft.vscodeinsiders", 25],
  ["dev.zed.zed", 30],
  ["com.exafunction.windsurf", 35],
  ["com.sublimetext.4", 40],
  ["com.sublimetext.3", 41],
  ["com.jetbrains.webstorm", 50],
  ["com.jetbrains.intellij", 51],
  ["com.jetbrains.pycharm", 52],
  ["com.jetbrains.goland", 53],
  ["com.apple.dt.xcode", 60],
  ["md.obsidian", 65],
  ["abnerworks.typora", 66],
  ["com.panic.nova", 70],
  ["com.barebones.bbedit", 75],
]);

const FOLDER_APP_PRIORITY = new Map<string, number>([
  ["com.apple.finder", 5],
  [CURSOR_MACOS_BUNDLE_ID, 10],
  ["com.todesktop.cursor", 10],
  ["com.microsoft.vscode", 20],
  ["com.microsoft.vscodeinsiders", 25],
  ["dev.zed.zed", 30],
  ["com.exafunction.windsurf", 35],
  ["com.mitchellh.ghostty", 40],
  ["dev.warp.warp-stable", 42],
  ["com.googlecode.iterm2", 45],
  ["com.apple.terminal", 50],
]);

function isEmbeddedHelperBundle(normalizedPath: string): boolean {
  const firstApp = normalizedPath.indexOf(".app/");
  return firstApp !== -1 && normalizedPath.includes("/Contents/", firstApp);
}

function isIgnoredAppPath(appPath: string): boolean {
  const normalized = appPath.replaceAll("\\", "/");
  return (
    IGNORED_PATH_PATTERNS.some((segment) => normalized.includes(segment)) ||
    isEmbeddedHelperBundle(normalized)
  );
}

function installLocationRank(appPath: string): number {
  const normalized = appPath.replaceAll("\\", "/");
  if (normalized.startsWith("/Applications/")) {
    return 0;
  }
  if (normalized.startsWith("/System/Applications/")) {
    return 1;
  }
  if (normalized.includes("/Applications/")) {
    return 2;
  }
  return 3;
}

function dedupeKey(app: RawDiscoveredApp): string {
  const bundle = app.bundleId?.trim().toLowerCase();
  if (bundle) {
    return `bundle:${bundle}`;
  }
  return `path:${app.appPath.trim().toLowerCase()}`;
}

function preferredCopy(
  existing: RawDiscoveredApp,
  candidate: RawDiscoveredApp
): RawDiscoveredApp {
  const isDefault = existing.isDefault || candidate.isDefault;
  const existingRank = installLocationRank(existing.appPath);
  const candidateRank = installLocationRank(candidate.appPath);

  const pickCandidate =
    candidateRank < existingRank ||
    (candidateRank === existingRank &&
      candidate.appPath.length < existing.appPath.length);
  const winner = pickCandidate ? candidate : existing;
  const iconDataUrl =
    winner.iconDataUrl ?? existing.iconDataUrl ?? candidate.iconDataUrl;

  return {
    ...winner,
    ...(iconDataUrl === undefined ? {} : { iconDataUrl }),
    isDefault,
  };
}

function priorityScore(
  app: RawDiscoveredApp,
  options: RankDiscoveredAppsOptions
): number {
  const key = (app.bundleId ?? app.id).toLowerCase();
  if (options.kind === "directory") {
    return FOLDER_APP_PRIORITY.get(key) ?? 1000;
  }
  if (options.isCodeOrText) {
    return CODE_EDITOR_PRIORITY.get(key) ?? 1000;
  }
  return 1000;
}

/**
 * Deduplicate, filter noisy copies, rank apps for the target type, and split
 * overflow entries into `category: "other"`.
 */
export function rankDiscoveredApps(
  rawApps: readonly RawDiscoveredApp[],
  options: RankDiscoveredAppsOptions
): readonly RankedDiscoveredApp[] {
  const primaryLimit = options.primaryLimit ?? DEFAULT_PRIMARY_LIMIT;
  const byKey = new Map<string, RawDiscoveredApp>();

  for (const app of rawApps) {
    if (app.appPath.trim() === "" || app.name.trim() === "") {
      continue;
    }
    if (isIgnoredAppPath(app.appPath)) {
      continue;
    }
    const key = dedupeKey(app);
    const existing = byKey.get(key);
    byKey.set(key, existing === undefined ? app : preferredCopy(existing, app));
  }

  const sorted = [...byKey.values()].toSorted((a, b) => {
    if (a.isDefault !== b.isDefault) {
      return a.isDefault ? -1 : 1;
    }
    const scoreDiff = priorityScore(a, options) - priorityScore(b, options);
    if (scoreDiff !== 0) {
      return scoreDiff;
    }
    return a.name.localeCompare(b.name);
  });

  return sorted.map((app, index) => ({
    ...app,
    category: index < primaryLimit ? "primary" : "other",
  }));
}
