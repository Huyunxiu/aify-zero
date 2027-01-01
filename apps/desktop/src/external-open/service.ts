import { realpath, stat } from "node:fs/promises";
import path from "node:path";

import type {
  ExternalAppDiscoveryResult,
  ExternalOpenQuery,
  OpenPathWithAppInput,
} from "@workspace/shared/desktop-open";
import type { Shell } from "electron";

import { rankDiscoveredApps } from "./app-ranker";
import type { RawDiscoveredApp } from "./app-ranker";
import {
  classifyExternalOpenTarget,
  isMacOsExecutableBundle,
} from "./type-classifier";
import type { ClassifiedExternalOpenTarget } from "./type-classifier";

export interface RegisteredExternalApp {
  readonly id: string;
  readonly name: string;
  readonly appPath: string;
  readonly bundleId?: string;
}

export interface ExternalOpenPlatformAdapter {
  discover(
    classified: ClassifiedExternalOpenTarget
  ): Promise<readonly RawDiscoveredApp[]>;
  launchWithApp(app: RegisteredExternalApp, targetPath: string): Promise<void>;
  openDefault(targetPath: string): Promise<void>;
  showInFolder(targetPath: string): void;
}

export interface InspectedLocalPath {
  readonly realPath: string;
  readonly isDirectory: boolean;
  readonly hasPosixExecuteBit: boolean;
}

export interface ExternalOpenServiceOptions {
  readonly adapter: ExternalOpenPlatformAdapter;
  readonly isLocalServer: () => boolean;
  readonly inspectPath?: (targetPath: string) => Promise<InspectedLocalPath>;
  readonly platform?: NodeJS.Platform;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
}

interface CacheEntry {
  readonly expiresAt: number;
  readonly result: ExternalAppDiscoveryResult;
}

const DEFAULT_CACHE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 128;

const TERMINAL_EXECUTOR_BUNDLE_IDS = new Set([
  "com.apple.terminal",
  "com.github.wez.wezterm",
  "com.googlecode.iterm2",
  "com.mitchellh.ghostty",
  "dev.warp.warp-stable",
  "net.kovidgoyal.kitty",
  "org.alacritty",
  "org.tabby",
]);

function canDiscoverEditors(classified: ClassifiedExternalOpenTarget): boolean {
  return !classified.isExecutable || classified.isCodeOrText;
}

function isTerminalExecutorApp(app: {
  readonly id: string;
  readonly bundleId?: string;
}): boolean {
  const key = (app.bundleId ?? app.id).trim().toLowerCase();
  return TERMINAL_EXECUTOR_BUNDLE_IDS.has(key);
}

/** Shared Electron shell helpers reused by platform adapters. */
export function createShellOpenHelpers(
  shell: Pick<Shell, "openPath" | "showItemInFolder">
): Pick<ExternalOpenPlatformAdapter, "openDefault" | "showInFolder"> {
  return {
    openDefault: async (targetPath: string) => {
      const errorMessage = await shell.openPath(targetPath);
      if (errorMessage !== "") {
        throw new Error(errorMessage);
      }
    },
    showInFolder: (targetPath: string) => {
      shell.showItemInFolder(targetPath);
    },
  };
}

/** Fallback adapter for Windows and Linux until native OS enumeration lands. */
export function createFallbackPlatformAdapter(
  shell: Pick<Shell, "openPath" | "showItemInFolder">
): ExternalOpenPlatformAdapter {
  return {
    ...createShellOpenHelpers(shell),
    discover: () => Promise.resolve([]),
    launchWithApp: () =>
      Promise.reject(
        new Error(
          "Opening with a specific app is not supported on this platform"
        )
      ),
  };
}

async function defaultInspectPath(
  targetPath: string
): Promise<InspectedLocalPath> {
  const resolved = await realpath(targetPath);
  const info = await stat(resolved);
  return {
    realPath: resolved,
    isDirectory: info.isDirectory(),
    hasPosixExecuteBit: (info.mode & 0o111) !== 0,
  };
}

function cacheKeyOf(classified: ClassifiedExternalOpenTarget): string {
  return [
    classified.kind,
    classified.preferenceKey,
    classified.extension ?? "",
    classified.skipExtensionLookup ? "1" : "0",
    classified.utiCandidates.join(","),
  ].join("|");
}

function assertAbsolutePath(targetPath: string): string {
  const trimmed = targetPath.trim();
  if (trimmed === "" || !path.isAbsolute(trimmed)) {
    throw new Error("Target path must be a non-empty absolute path");
  }
  return trimmed;
}

/**
 * Main-process service owning type-based OS app discovery, caching, app
 * allowlist registration, and security guards for External Open.
 */
export class ExternalOpenService {
  private readonly adapter: ExternalOpenPlatformAdapter;
  private readonly isLocalServer: () => boolean;
  private readonly inspectPath: (
    targetPath: string
  ) => Promise<InspectedLocalPath>;
  private readonly platform: NodeJS.Platform;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly discoveryCache = new Map<string, CacheEntry>();
  private readonly registeredApps = new Map<string, RegisteredExternalApp>();

  constructor(options: ExternalOpenServiceOptions) {
    this.adapter = options.adapter;
    this.isLocalServer = options.isLocalServer;
    this.inspectPath = options.inspectPath ?? defaultInspectPath;
    this.platform = options.platform ?? process.platform;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  private assertLocalServer(): void {
    if (!this.isLocalServer()) {
      throw new Error(
        "External local app opening is disabled when attached to a remote server"
      );
    }
  }

  async listApps(
    query: ExternalOpenQuery
  ): Promise<ExternalAppDiscoveryResult> {
    this.assertLocalServer();

    const classified = classifyExternalOpenTarget(query);
    const key = cacheKeyOf(classified);
    const currentTime = this.now();
    const cached = this.discoveryCache.get(key);
    if (cached !== undefined && cached.expiresAt > currentTime) {
      return cached.result;
    }

    const rawApps = canDiscoverEditors(classified)
      ? await this.adapter.discover(classified)
      : [];
    const safeRawApps = classified.isExecutable
      ? rawApps.filter((app) => !isTerminalExecutorApp(app))
      : rawApps;
    const ranked = rankDiscoveredApps(safeRawApps, {
      kind: classified.kind,
      isCodeOrText: classified.isCodeOrText,
    });

    for (const app of ranked) {
      this.registeredApps.set(app.id, {
        id: app.id,
        name: app.name,
        appPath: app.appPath,
        ...(app.bundleId === undefined ? {} : { bundleId: app.bundleId }),
      });
    }

    const result: ExternalAppDiscoveryResult = {
      apps: ranked.map((app) => ({
        id: app.id,
        name: app.name,
        ...(app.iconDataUrl === undefined
          ? {}
          : { iconDataUrl: app.iconDataUrl }),
        isDefault: app.isDefault,
        category: app.category,
      })),
      canOpenDefault: !classified.isExecutable,
      executableRestricted: classified.isExecutable,
      preferenceKey: classified.preferenceKey,
    };

    if (this.discoveryCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.discoveryCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.discoveryCache.delete(oldestKey);
      }
    }
    this.discoveryCache.set(key, {
      expiresAt: currentTime + this.cacheTtlMs,
      result,
    });

    return result;
  }

  private async classifyResolvedTarget(targetPath: string): Promise<{
    readonly realPath: string;
    readonly isExecutable: boolean;
    readonly isCodeOrText: boolean;
  }> {
    const inspected = await this.inspectPath(targetPath);
    const baseName = path.basename(inspected.realPath);

    if (inspected.isDirectory) {
      if (isMacOsExecutableBundle(baseName)) {
        return {
          realPath: inspected.realPath,
          isExecutable: true,
          isCodeOrText: false,
        };
      }
      return {
        realPath: inspected.realPath,
        isExecutable: false,
        isCodeOrText: false,
      };
    }

    const classified = classifyExternalOpenTarget({
      kind: "file",
      filename: baseName,
    });
    const isPosixExtensionlessExecutable =
      this.platform !== "win32" &&
      classified.extension === null &&
      !classified.isCodeOrText &&
      inspected.hasPosixExecuteBit;

    return {
      realPath: inspected.realPath,
      isExecutable: classified.isExecutable || isPosixExtensionlessExecutable,
      isCodeOrText: classified.isCodeOrText,
    };
  }

  async openPathWithApp(input: OpenPathWithAppInput): Promise<void> {
    this.assertLocalServer();
    const targetPath = assertAbsolutePath(input.targetPath);
    const resolved = await this.classifyResolvedTarget(targetPath);

    if (input.appId === undefined) {
      if (resolved.isExecutable) {
        throw new Error(
          "Direct execution of executable files is blocked; choose an editor or reveal in folder"
        );
      }
      await this.adapter.openDefault(resolved.realPath);
      return;
    }

    if (resolved.isExecutable && !resolved.isCodeOrText) {
      throw new Error(
        "Opening binary executable or installer files externally is blocked; reveal in folder instead"
      );
    }

    const registered = this.registeredApps.get(input.appId);
    if (registered === undefined) {
      throw new Error(
        `Rejected unregistered external app identifier: ${input.appId}`
      );
    }

    if (resolved.isExecutable && isTerminalExecutorApp(registered)) {
      throw new Error(
        `Rejected opening executable file with terminal app: ${registered.name}`
      );
    }

    await this.adapter.launchWithApp(registered, resolved.realPath);
  }

  showItemInFolder(targetPath: string): void {
    this.assertLocalServer();
    const absolutePath = assertAbsolutePath(targetPath);
    this.adapter.showInFolder(absolutePath);
  }
}
