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
const ICON_LOOKUP_TIMEOUT_MS = 6000;
const MAX_ICON_CACHE_ENTRIES = 256;
const ICON_DATA_URL_PREFIX = "data:image/png;base64,";
const MAX_ICON_DATA_URL_LENGTH = 256 * 1024;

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

// NSWorkspace.iconForFile returns the real per-app icon on macOS. Electron
// app.getFileIcon can return the same generic placeholder for every .app
// bundle, so JXA renders a 32px PNG and Electron stays as the fallback.
export const MACOS_ICON_JXA = `
ObjC.import("AppKit");
function iconDataUrl(appPath, size) {
  const icon = $.NSWorkspace.sharedWorkspace.iconForFile(appPath);
  if (!icon || icon.isNil()) {
    return null;
  }
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, size, size, 8, 4, true, false, "NSCalibratedRGBColorSpace", 0, 0);
  if (!rep || rep.isNil()) {
    return null;
  }
  const context = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);
  if (!context || context.isNil()) {
    return null;
  }
  $.NSGraphicsContext.setCurrentContext(context);
  icon.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, size, size), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1.0);
  const png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
  if (!png || png.isNil()) {
    return null;
  }
  const base64 = ObjC.unwrap(png.base64EncodedStringWithOptions(0));
  return base64 ? "data:image/png;base64," + String(base64) : null;
}
function run(argv) {
  const paths = JSON.parse(argv[0] || "[]");
  const out = {};
  for (let i = 0; i < paths.length; i++) {
    const appPath = String(paths[i]);
    try {
      out[appPath] = iconDataUrl(appPath, 32);
    } catch (error) {
      out[appPath] = null;
    }
  }
  return JSON.stringify(out);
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
 * `osascript` (JXA), AppKit `NSWorkspace.iconForFile` icons with Electron
 * `app.getFileIcon` as fallback, and `/usr/bin/open`.
 */
export function createMacOsPlatformAdapter(
  deps: MacOsOpenProviderDeps
): ExternalOpenPlatformAdapter {
  const iconCache = new Map<string, string | undefined>();
  const runCommand: RunExternalCommand =
    deps.runCommand ??
    ((file, args, options) => execFileAsync(file, [...args], options));

  function rememberIcon(appPath: string, dataUrl: string | undefined): void {
    if (!iconCache.has(appPath) && iconCache.size >= MAX_ICON_CACHE_ENTRIES) {
      const oldestKey = iconCache.keys().next().value;
      if (oldestKey !== undefined) {
        iconCache.delete(oldestKey);
      }
    }
    iconCache.set(appPath, dataUrl);
  }

  async function lookupIconsViaJxa(
    appPaths: readonly string[]
  ): Promise<ReadonlyMap<string, string>> {
    const found = new Map<string, string>();
    if (appPaths.length === 0) {
      return found;
    }
    try {
      const res = await runCommand(
        OSASCRIPT_BIN,
        ["-l", "JavaScript", "-e", MACOS_ICON_JXA, JSON.stringify(appPaths)],
        {
          timeout: ICON_LOOKUP_TIMEOUT_MS,
          maxBuffer: 4 * 1024 * 1024,
        }
      );
      const stdout = res.stdout.trim();
      if (stdout === "") {
        return found;
      }
      const parsed = JSON.parse(stdout) as Record<string, unknown>;
      for (const [appPath, value] of Object.entries(parsed)) {
        if (
          typeof value === "string" &&
          value.startsWith(ICON_DATA_URL_PREFIX) &&
          value.length <= MAX_ICON_DATA_URL_LENGTH
        ) {
          found.set(appPath, value);
        }
      }
    } catch (error) {
      deps.log?.("macOS external app icon lookup failed", error);
    }
    return found;
  }

  async function fallbackFileIcon(
    appPath: string
  ): Promise<string | undefined> {
    try {
      const image = await deps.app.getFileIcon(appPath, { size: "normal" });
      return image.isEmpty() ? undefined : image.toDataURL();
    } catch {
      return undefined;
    }
  }

  async function resolveIcons(appPaths: readonly string[]): Promise<void> {
    const missing = [...new Set(appPaths)].filter(
      (appPath) => !iconCache.has(appPath)
    );
    if (missing.length === 0) {
      return;
    }
    const fromJxa = await lookupIconsViaJxa(missing);
    await Promise.all(
      missing.map(async (appPath) => {
        const dataUrl =
          fromJxa.get(appPath) ?? (await fallbackFileIcon(appPath));
        rememberIcon(appPath, dataUrl);
      })
    );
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

    await resolveIcons(rawItems.map((item) => item.appPath));

    const enriched = rawItems.map((item): RawDiscoveredApp => {
      const iconDataUrl = iconCache.get(item.appPath);
      const name =
        item.name?.trim() || path.basename(item.appPath).replace(/\.app$/i, "");
      const id = item.bundleId?.trim() || item.appPath;
      return {
        id,
        name,
        appPath: item.appPath,
        ...(item.bundleId ? { bundleId: item.bundleId } : {}),
        ...(iconDataUrl === undefined ? {} : { iconDataUrl }),
        isDefault: defaultPath !== null && item.appPath === defaultPath,
      };
    });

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
