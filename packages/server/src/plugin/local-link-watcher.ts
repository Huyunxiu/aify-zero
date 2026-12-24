import { existsSync, watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import path from "node:path";

import { logger } from "@workspace/shared/logger";

import {
  AGENT_PLUGIN_MANIFEST_FILENAME,
  AIFY_MANIFEST_FILENAME,
  DEFAULT_HOOKS_FILENAME,
  DEFAULT_MCP_FILENAME,
  DEFAULT_SKILLS_DIRNAME,
  SKILL_FILENAME,
} from "./manifest-loader";

const WATCHED_BASENAMES = new Set([
  AIFY_MANIFEST_FILENAME,
  AGENT_PLUGIN_MANIFEST_FILENAME,
  DEFAULT_MCP_FILENAME,
  DEFAULT_HOOKS_FILENAME,
  SKILL_FILENAME,
]);

/** Whether a relative path emitted by `fs.watch` should trigger a plugin reload. */
export function isWatchedPluginFileEvent(filename: string | null): boolean {
  if (filename === null || filename === "") {
    return true;
  }
  const normalized = filename.replaceAll("\\", "/");
  const base = path.basename(normalized);
  if (WATCHED_BASENAMES.has(base)) {
    return true;
  }
  if (
    normalized === DEFAULT_SKILLS_DIRNAME ||
    normalized.startsWith(`${DEFAULT_SKILLS_DIRNAME}/`)
  ) {
    return true;
  }
  return false;
}

export interface LocalLinkWatcherOptions {
  /** Debounce window in milliseconds before firing `onChange`. Defaults to 120ms. */
  readonly debounceMs?: number;
  /** Invoked when a watched local-link directory changes. */
  readonly onChange: (installId: string) => Promise<void> | void;
}

interface WatchEntry {
  readonly dirPath: string;
  watcher: FSWatcher | null;
  mode: "direct" | "parent";
  timer: ReturnType<typeof setTimeout> | null;
}

function closeSingleWatcher(entry: WatchEntry): void {
  if (entry.watcher !== null) {
    try {
      entry.watcher.close();
    } catch {
      // Ignore errors on already-closed OS watchers.
    }
    entry.watcher = null;
  }
}

/**
 * Debounced filesystem watcher for `local-link` Plugin and standalone Skill directories.
 *
 * Watches `aify-plugin.json`, `plugin.json`, `mcp.json`, `hooks.json`, and
 * `SKILL.md` directly on the local directory without creating OS symlinks.
 * When a watched directory is temporarily removed, falls back to watching its
 * parent directory so restoring the directory triggers automatic recovery.
 */
export function createLocalLinkWatcher(options: LocalLinkWatcherOptions) {
  const debounceMs = options.debounceMs ?? 120;
  const entries = new Map<string, WatchEntry>();
  let closed = false;

  const schedule = (installId: string) => {
    if (closed) {
      return;
    }
    const entry = entries.get(installId);
    if (!entry) {
      return;
    }
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
    }
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (closed || !entries.has(installId)) {
        return;
      }
      // If the directory came back while watching its parent, switch back to direct watch.
      if (entry.mode === "parent" && existsSync(entry.dirPath)) {
        attachWatcher(installId, entry);
      } else if (entry.mode === "direct" && !existsSync(entry.dirPath)) {
        attachWatcher(installId, entry);
      }
      void Promise.resolve(options.onChange(installId)).catch(
        (error: unknown) => {
          logger.warn(
            `[plugin] local-link reload failed for ${installId}`,
            error
          );
        }
      );
    }, debounceMs);
  };

  const attachWatcher = (installId: string, entry: WatchEntry) => {
    closeSingleWatcher(entry);
    if (closed) {
      return;
    }

    if (existsSync(entry.dirPath)) {
      try {
        const watcher = watch(
          entry.dirPath,
          { recursive: true },
          (_eventType, filename) => {
            if (isWatchedPluginFileEvent(filename)) {
              schedule(installId);
            }
          }
        );
        watcher.on("error", () => {
          // Directory may have been removed; fall back to parent watch and trigger reload.
          if (entries.get(installId) === entry && !closed) {
            attachWatcher(installId, entry);
            schedule(installId);
          }
        });
        entry.watcher = watcher;
        entry.mode = "direct";
        return;
      } catch {
        // Fall through to parent watch below.
      }
    }

    const parentDir = path.dirname(entry.dirPath);
    const targetName = path.basename(entry.dirPath);
    if (!existsSync(parentDir)) {
      entry.mode = "parent";
      return;
    }
    try {
      const watcher = watch(parentDir, (_eventType, filename) => {
        if (filename === null || filename === targetName) {
          schedule(installId);
        }
      });
      watcher.on("error", () => {
        closeSingleWatcher(entry);
      });
      entry.watcher = watcher;
      entry.mode = "parent";
    } catch {
      entry.mode = "parent";
    }
  };

  return {
    watchDirectory(installId: string, dirPath: string): void {
      if (closed) {
        return;
      }
      const existing = entries.get(installId);
      if (existing) {
        if (existing.dirPath === dirPath && existing.watcher !== null) {
          return;
        }
        if (existing.timer !== null) {
          clearTimeout(existing.timer);
        }
        closeSingleWatcher(existing);
      }

      const entry: WatchEntry = {
        dirPath,
        watcher: null,
        mode: "direct",
        timer: null,
      };
      entries.set(installId, entry);
      attachWatcher(installId, entry);
    },

    unwatch(installId: string): void {
      const entry = entries.get(installId);
      if (!entry) {
        return;
      }
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
      }
      closeSingleWatcher(entry);
      entries.delete(installId);
    },

    close(): void {
      closed = true;
      for (const entry of entries.values()) {
        if (entry.timer !== null) {
          clearTimeout(entry.timer);
        }
        closeSingleWatcher(entry);
      }
      entries.clear();
    },
  };
}

export type LocalLinkWatcher = ReturnType<typeof createLocalLinkWatcher>;
