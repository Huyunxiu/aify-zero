import { existsSync, lstatSync, readdirSync, watch } from "node:fs";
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
  /** Safety-net stat sweep interval (ms) while at least one local-link is active. Defaults to 500ms. */
  readonly fallbackPollMs?: number;
  /** Invoked when a watched local-link directory changes. */
  readonly onChange: (installId: string) => Promise<void> | void;
}

type WatchTargetKind = "root-dir" | "skills-dir" | "skill-child-dir" | "file";

interface WatchEntry {
  readonly dirPath: string;
  lastExists: boolean;
  lastFingerprint: string;
  parentWatcher: FSWatcher | null;
  /** Non-recursive watchers for directories and target manifest/skill files. */
  watchers: Map<string, FSWatcher>;
  timer: ReturnType<typeof setTimeout> | null;
}

function closeWatcherHandle(handle: FSWatcher | null): null {
  if (handle !== null) {
    try {
      handle.close();
    } catch {
      // Ignore errors on already-closed OS watchers.
    }
  }
  return null;
}

function closeAllWatchers(entry: WatchEntry): void {
  for (const handle of entry.watchers.values()) {
    closeWatcherHandle(handle);
  }
  entry.watchers.clear();
}

/**
 * Enumerate every directory and file that belongs to one `local-link` target.
 *
 * Watching directories catches create/delete/rename (including atomic editor saves),
 * while watching the exact manifest/skill files directly catches in-place overwrites.
 */
function listTargetWatches(pluginRoot: string): Map<string, WatchTargetKind> {
  const targets = new Map<string, WatchTargetKind>();
  if (!existsSync(pluginRoot)) {
    return targets;
  }

  targets.set(pluginRoot, "root-dir");

  for (const rootFile of WATCHED_BASENAMES) {
    const candidate = path.join(pluginRoot, rootFile);
    if (existsSync(candidate)) {
      try {
        if (lstatSync(candidate).isFile()) {
          targets.set(candidate, "file");
        }
      } catch {
        // Ignore transient races.
      }
    }
  }

  const skillsDir = path.join(pluginRoot, DEFAULT_SKILLS_DIRNAME);
  if (existsSync(skillsDir)) {
    try {
      if (lstatSync(skillsDir).isDirectory()) {
        targets.set(skillsDir, "skills-dir");
        for (const child of readdirSync(skillsDir, { withFileTypes: true })) {
          if (!child.isDirectory()) {
            continue;
          }
          const childDir = path.join(skillsDir, child.name);
          targets.set(childDir, "skill-child-dir");
          const skillFile = path.join(childDir, SKILL_FILENAME);
          if (existsSync(skillFile)) {
            try {
              if (lstatSync(skillFile).isFile()) {
                targets.set(skillFile, "file");
              }
            } catch {
              // Ignore transient races.
            }
          }
        }
      }
    } catch {
      // Ignore races if skillsDir disappears while enumerating.
    }
  }

  return targets;
}

/** Lightweight `(path, size, mtimeMs)` fingerprint of a local-link target's watched files. */
function computeTargetFingerprint(pluginRoot: string): string {
  if (!existsSync(pluginRoot)) {
    return "missing";
  }
  const targets = listTargetWatches(pluginRoot);
  const parts: string[] = ["exists"];
  for (const [targetPath, kind] of targets) {
    if (kind !== "file") {
      continue;
    }
    try {
      const stat = lstatSync(targetPath);
      parts.push(
        `${path.relative(pluginRoot, targetPath)}:${stat.size}:${Math.trunc(stat.mtimeMs)}`
      );
    } catch {
      parts.push(`${path.relative(pluginRoot, targetPath)}:gone`);
    }
  }
  return parts.toSorted().join("|");
}

/**
 * Debounced filesystem watcher for `local-link` Plugin and standalone Skill directories.
 *
 * Uses OS `fs.watch` for immediate reload on file edits and directory changes, paired
 * with a lightweight `stat` fingerprint sweep (active only when at least one `local-link`
 * directory is registered) so dropped FSEvents or virtual-FS misses still recover cleanly.
 */
export function createLocalLinkWatcher(options: LocalLinkWatcherOptions) {
  const debounceMs = options.debounceMs ?? 120;
  const fallbackPollMs = options.fallbackPollMs ?? 500;
  const entries = new Map<string, WatchEntry>();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const stopPollIfIdle = () => {
    if (entries.size === 0 && pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const ensurePollRunning = () => {
    if (closed || pollTimer !== null || entries.size === 0) {
      return;
    }
    pollTimer = setInterval(() => {
      if (closed) {
        return;
      }
      for (const [installId, entry] of entries) {
        const fingerprint = computeTargetFingerprint(entry.dirPath);
        if (fingerprint !== entry.lastFingerprint) {
          entry.lastFingerprint = fingerprint;
          entry.lastExists = existsSync(entry.dirPath);
          schedule(installId);
        }
      }
    }, fallbackPollMs);
    pollTimer.unref?.();
  };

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
      entry.lastExists = existsSync(entry.dirPath);
      entry.lastFingerprint = computeTargetFingerprint(entry.dirPath);
      syncWatchers(installId, entry);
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

  const attachSingleTarget = (
    installId: string,
    entry: WatchEntry,
    targetPath: string,
    kind: WatchTargetKind
  ) => {
    try {
      const handle = watch(targetPath, (eventType, filename) => {
        if (!existsSync(entry.dirPath)) {
          entry.lastExists = false;
          closeAllWatchers(entry);
          schedule(installId);
          return;
        }
        if (kind === "file") {
          if (eventType === "rename") {
            closeWatcherHandle(handle);
            entry.watchers.delete(targetPath);
          }
          schedule(installId);
          return;
        }
        if (kind === "skills-dir") {
          syncWatchers(installId, entry);
          schedule(installId);
          return;
        }
        if (kind === "root-dir") {
          if (isWatchedPluginFileEvent(filename)) {
            syncWatchers(installId, entry);
            schedule(installId);
          }
          return;
        }
        if (
          filename === null ||
          filename === "" ||
          filename === SKILL_FILENAME
        ) {
          syncWatchers(installId, entry);
          schedule(installId);
        }
      });
      handle.on("error", () => {
        closeWatcherHandle(handle);
        entry.watchers.delete(targetPath);
        if (entries.get(installId) === entry && !closed) {
          schedule(installId);
        }
      });
      entry.watchers.set(targetPath, handle);
    } catch {
      // Ignore paths that disappear before watch attaches.
    }
  };

  const syncWatchers = (installId: string, entry: WatchEntry) => {
    if (closed) {
      return;
    }
    const desired = listTargetWatches(entry.dirPath);

    for (const [watchedPath, handle] of entry.watchers) {
      if (!desired.has(watchedPath)) {
        closeWatcherHandle(handle);
        entry.watchers.delete(watchedPath);
      }
    }

    for (const [targetPath, kind] of desired) {
      if (entry.watchers.has(targetPath)) {
        continue;
      }
      attachSingleTarget(installId, entry, targetPath, kind);
    }
  };

  const attachParentWatcher = (installId: string, entry: WatchEntry) => {
    entry.parentWatcher = closeWatcherHandle(entry.parentWatcher);
    if (closed) {
      return;
    }
    const parentDir = path.dirname(entry.dirPath);
    const targetName = path.basename(entry.dirPath);
    if (!existsSync(parentDir)) {
      return;
    }
    try {
      const handle = watch(parentDir, (_eventType, filename) => {
        const nowExists = existsSync(entry.dirPath);
        if (
          filename === null ||
          filename === targetName ||
          nowExists !== entry.lastExists
        ) {
          entry.lastExists = nowExists;
          schedule(installId);
        }
      });
      handle.on("error", () => {
        entry.parentWatcher = closeWatcherHandle(entry.parentWatcher);
      });
      entry.parentWatcher = handle;
    } catch {
      entry.parentWatcher = null;
    }
  };

  return {
    watchDirectory(installId: string, dirPath: string): void {
      if (closed) {
        return;
      }
      const existing = entries.get(installId);
      if (existing) {
        if (existing.dirPath === dirPath) {
          existing.lastExists = existsSync(dirPath);
          existing.lastFingerprint = computeTargetFingerprint(dirPath);
          syncWatchers(installId, existing);
          ensurePollRunning();
          return;
        }
        if (existing.timer !== null) {
          clearTimeout(existing.timer);
        }
        closeAllWatchers(existing);
        existing.parentWatcher = closeWatcherHandle(existing.parentWatcher);
      }

      const entry: WatchEntry = {
        dirPath,
        lastExists: existsSync(dirPath),
        lastFingerprint: computeTargetFingerprint(dirPath),
        parentWatcher: null,
        watchers: new Map(),
        timer: null,
      };
      entries.set(installId, entry);
      attachParentWatcher(installId, entry);
      syncWatchers(installId, entry);
      ensurePollRunning();
    },

    unwatch(installId: string): void {
      const entry = entries.get(installId);
      if (!entry) {
        return;
      }
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
      }
      closeAllWatchers(entry);
      entry.parentWatcher = closeWatcherHandle(entry.parentWatcher);
      entries.delete(installId);
      stopPollIfIdle();
    },

    close(): void {
      closed = true;
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      for (const entry of entries.values()) {
        if (entry.timer !== null) {
          clearTimeout(entry.timer);
        }
        closeAllWatchers(entry);
        entry.parentWatcher = closeWatcherHandle(entry.parentWatcher);
      }
      entries.clear();
    },
  };
}

export type LocalLinkWatcher = ReturnType<typeof createLocalLinkWatcher>;
