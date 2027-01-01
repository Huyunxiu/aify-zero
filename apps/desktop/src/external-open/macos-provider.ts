import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import type { App, Shell } from "electron";

import type { RawDiscoveredApp } from "./app-ranker";
import { createShellOpenHelpers } from "./service";
import type {
  ExternalOpenPlatformAdapter,
  RegisteredExternalApp,
} from "./service";
import type { ClassifiedExternalOpenTarget } from "./type-classifier";

const execFileAsync = promisify(execFile);

const OSASCRIPT_BIN = "/usr/bin/osascript";
const OPEN_BIN = "/usr/bin/open";
const DISCOVERY_TIMEOUT_MS = 4000;
const MAX_ICON_CACHE_ENTRIES = 256;

// UniformTypeIdentifiers lacks JXA BridgeSupport, so `UTType` must be looked up
// via `NSClassFromString("UTType")` after loading the framework bundle.
export const MACOS_DISCOVERY_JXA = `
ObjC.import("AppKit");
const utBundle = $.NSBundle.bundleWithPath("/System/Library/Frameworks/UniformTypeIdentifiers.framework");
if (utBundle && !utBundle.isNil()) {
  utBundle.load;
}

function run(argv) {
  const payload = JSON.parse(argv[0] || "{}");
  const ws = $.NSWorkspace.sharedWorkspace;
  const fm = $.NSFileManager.defaultManager;
  const UTType = $.NSClassFromString("UTType");
  if (!UTType || UTType.isNil()) {
    return JSON.stringify({ defaultPath: null, apps: [] });
  }

  const types = [];
  if (payload.extension && !payload.skipExtensionLookup) {
    const cleanExt = String(payload.extension).replace(/^\\./, "");
    if (cleanExt.length > 0) {
      const extType = UTType.typeWithFilenameExtension(cleanExt);
      if (extType && !extType.isNil()) {
        types.push(extType);
      }
    }
  }

  const utis = Array.isArray(payload.utiCandidates) ? payload.utiCandidates : [];
  for (let i = 0; i < utis.length; i++) {
    const ut = UTType.typeWithIdentifier(String(utis[i]));
    if (ut && !ut.isNil()) {
      types.push(ut);
    }
  }

  const seenPaths = new Set();
  let defaultPath = null;
  const results = [];

  function pushAppUrl(appUrl) {
    if (!appUrl || appUrl.isNil()) {
      return null;
    }
    const appPath = ObjC.unwrap(appUrl.path);
    if (!appPath) {
      return null;
    }
    const normalizedPath = String(appPath);
    if (seenPaths.has(normalizedPath)) {
      return normalizedPath;
    }
    seenPaths.add(normalizedPath);
    const bundle = $.NSBundle.bundleWithURL(appUrl);
    const rawBundleId =
      bundle && !bundle.isNil() && bundle.bundleIdentifier && !bundle.bundleIdentifier.isNil()
        ? ObjC.unwrap(bundle.bundleIdentifier)
        : "";
    const rawDisplayName = ObjC.unwrap(fm.displayNameAtPath(normalizedPath));
    const name = String(rawDisplayName || "").replace(/\\.app$/i, "");
    results.push({
      appPath: normalizedPath,
      bundleId: rawBundleId ? String(rawBundleId) : undefined,
      name: name || normalizedPath,
    });
    return normalizedPath;
  }

  for (let t = 0; t < types.length; t++) {
    const ut = types[t];
    if (defaultPath === null) {
      const defUrl = ws.URLForApplicationToOpenContentType(ut);
      const addedDefault = pushAppUrl(defUrl);
      if (addedDefault !== null) {
        defaultPath = addedDefault;
      }
    }
    const urls = ws.URLsForApplicationsToOpenContentType(ut);
    if (!urls || urls.isNil()) {
      continue;
    }
    for (let i = 0; i < urls.count; i++) {
      pushAppUrl(urls.objectAtIndex(i));
    }
  }

  return JSON.stringify({
    defaultPath,
    apps: results,
  });
}
`;

interface MacOsDiscoveryPayload {
  readonly defaultPath?: string | null;
  readonly apps?: readonly {
    readonly appPath?: string;
    readonly bundleId?: string;
    readonly name?: string;
  }[];
}

export type RunExternalCommand = (
  file: string,
  args: readonly string[],
  options: { readonly timeout: number; readonly maxBuffer?: number }
) => Promise<{ readonly stdout: string }>;

export interface MacOsOpenProviderDeps {
  readonly app: Pick<App, "getFileIcon">;
  readonly shell: Pick<Shell, "openPath" | "showItemInFolder">;
  readonly runCommand?: RunExternalCommand;
  readonly log?: (message: string, error?: unknown) => void;
}

/**
 * Create the macOS LaunchServices external-open adapter using built-in
 * `osascript` (JXA), Electron `app.getFileIcon`, and `/usr/bin/open`.
 */
export function createMacOsPlatformAdapter(
  deps: MacOsOpenProviderDeps
): ExternalOpenPlatformAdapter {
  const iconCache = new Map<string, string | undefined>();
  const runCommand: RunExternalCommand =
    deps.runCommand ??
    ((file, args, options) => execFileAsync(file, [...args], options));

  async function resolveIcon(appPath: string): Promise<string | undefined> {
    if (iconCache.has(appPath)) {
      return iconCache.get(appPath);
    }
    try {
      const image = await deps.app.getFileIcon(appPath, { size: "small" });
      const dataUrl = image.isEmpty() ? undefined : image.toDataURL();
      if (iconCache.size >= MAX_ICON_CACHE_ENTRIES) {
        const oldestKey = iconCache.keys().next().value;
        if (oldestKey !== undefined) {
          iconCache.delete(oldestKey);
        }
      }
      iconCache.set(appPath, dataUrl);
      return dataUrl;
    } catch {
      iconCache.set(appPath, undefined);
      return undefined;
    }
  }

  async function discover(
    classified: ClassifiedExternalOpenTarget
  ): Promise<readonly RawDiscoveredApp[]> {
    const queryArg = JSON.stringify({
      extension: classified.extension,
      skipExtensionLookup: classified.skipExtensionLookup,
      utiCandidates: classified.utiCandidates,
    });

    let stdout: string;
    try {
      const res = await runCommand(
        OSASCRIPT_BIN,
        ["-l", "JavaScript", "-e", MACOS_DISCOVERY_JXA, queryArg],
        {
          timeout: DISCOVERY_TIMEOUT_MS,
          maxBuffer: 1024 * 1024,
        }
      );
      stdout = res.stdout.trim();
    } catch (error) {
      deps.log?.("macOS external app discovery failed", error);
      return [];
    }

    if (stdout === "") {
      return [];
    }

    let parsed: MacOsDiscoveryPayload;
    try {
      parsed = JSON.parse(stdout) as MacOsDiscoveryPayload;
    } catch (error) {
      deps.log?.("macOS external app discovery returned invalid JSON", error);
      return [];
    }

    const defaultPath = parsed.defaultPath ?? null;
    const rawItems = (parsed.apps ?? []).filter(
      (item): item is { appPath: string; bundleId?: string; name?: string } =>
        typeof item.appPath === "string" && item.appPath.trim() !== ""
    );

    const enriched = await Promise.all(
      rawItems.map(async (item): Promise<RawDiscoveredApp> => {
        const iconDataUrl = await resolveIcon(item.appPath);
        const name =
          item.name?.trim() ||
          path.basename(item.appPath).replace(/\.app$/i, "");
        const id = item.bundleId?.trim() || item.appPath;
        return {
          id,
          name,
          appPath: item.appPath,
          ...(item.bundleId ? { bundleId: item.bundleId } : {}),
          ...(iconDataUrl === undefined ? {} : { iconDataUrl }),
          isDefault: defaultPath !== null && item.appPath === defaultPath,
        };
      })
    );

    return enriched;
  }

  async function launchWithApp(
    appRecord: RegisteredExternalApp,
    targetPath: string
  ): Promise<void> {
    const args = appRecord.bundleId
      ? ["-b", appRecord.bundleId, "--", targetPath]
      : ["-a", appRecord.appPath, "--", targetPath];
    await runCommand(OPEN_BIN, args, { timeout: 10_000 });
  }

  return {
    ...createShellOpenHelpers(deps.shell),
    discover,
    launchWithApp,
  };
}
