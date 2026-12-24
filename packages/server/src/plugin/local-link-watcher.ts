import {
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  statSync,
  watch,
} from "node:fs";
import type { Dirent, FSWatcher, Stats } from "node:fs";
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
import type { PluginSkillWatchTarget } from "./manifest-loader";

const WATCHED_BASENAMES = new Set([
  AIFY_MANIFEST_FILENAME,
  AGENT_PLUGIN_MANIFEST_FILENAME,
  DEFAULT_MCP_FILENAME,
  DEFAULT_HOOKS_FILENAME,
  SKILL_FILENAME,
]);

const ROOT_MANIFEST_FILENAMES = [
  AIFY_MANIFEST_FILENAME,
  AGENT_PLUGIN_MANIFEST_FILENAME,
  SKILL_FILENAME,
];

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

/** Absolute filesystem targets watched for one `local-link` directory. */
export interface LocalLinkWatchTargets {
  readonly skills: readonly PluginSkillWatchTarget[];
  readonly files: readonly string[];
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
  skills: readonly PluginSkillWatchTarget[];
  watchFiles: readonly string[];
  lastExists: boolean;
  lastFingerprint: string;
  parentWatcher: FSWatcher | null;
  /** Non-recursive watchers for directories and target manifest/skill files. */
  watchers: Map<string, FSWatcher>;
  timer: ReturnType<typeof setTimeout> | null;
}

function defaultWatchTargets(dirPath: string): LocalLinkWatchTargets {
  return {
    skills: [
      {
        path: path.join(dirPath, DEFAULT_SKILLS_DIRNAME),
        singleSkill: false,
      },
    ],
    files: [
      path.join(dirPath, DEFAULT_MCP_FILENAME),
      path.join(dirPath, DEFAULT_HOOKS_FILENAME),
    ],
  };
}

function normalizeWatchTargets(
  dirPath: string,
  targets: LocalLinkWatchTargets | undefined
): LocalLinkWatchTargets {
  const source = targets ?? defaultWatchTargets(dirPath);
  const skills = new Map<string, PluginSkillWatchTarget>();
  for (const skill of source.skills) {
    const resolved = path.isAbsolute(skill.path)
      ? skill.path
      : path.resolve(dirPath, skill.path);
    skills.set(resolved, { ...skill, path: resolved });
  }
  const files = new Set<string>();
  for (const file of source.files) {
    files.add(path.isAbsolute(file) ? file : path.resolve(dirPath, file));
  }
  return {
    skills: [...skills.values()].toSorted((a, b) =>
      a.path.localeCompare(b.path)
    ),
    files: [...files].toSorted(),
  };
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

function lstatExists(targetPath: string): boolean {
  try {
    lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

/** Resolve `candidate` to a real path strictly inside `rootReal`, or null. */
function resolveContainedReal(
  rootReal: string,
  candidate: string
): string | null {
  try {
    const resolved = realpathSync(candidate);
    const rel = path.relative(rootReal, resolved);
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
      return resolved;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Enumerate every directory and file that belongs to one `local-link` target.
 *
 * Watching directories catches create/delete/rename (including atomic editor saves),
 * while watching the exact manifest/skill files directly catches in-place overwrites.
 */
function listTargetWatches(entry: WatchEntry): Map<string, WatchTargetKind> {
  const targets = new Map<string, WatchTargetKind>();
  if (!existsSync(entry.dirPath)) {
    return targets;
  }

  let rootReal: string;
  try {
    rootReal = realpathSync(entry.dirPath);
  } catch {
    return targets;
  }

  targets.set(entry.dirPath, "root-dir");
  for (const rootFile of ROOT_MANIFEST_FILENAMES) {
    targets.set(path.join(entry.dirPath, rootFile), "file");
  }
  for (const file of entry.watchFiles) {
    targets.set(file, "file");
  }

  for (const skillTarget of entry.skills) {
    const containerPath = skillTarget.path;
    if (!lstatExists(containerPath)) {
      targets.set(containerPath, "skills-dir");
      continue;
    }
    const containerReal = resolveContainedReal(rootReal, containerPath);
    if (containerReal === null) {
      continue;
    }
    let containerStat: Stats;
    try {
      containerStat = statSync(containerReal);
    } catch {
      continue;
    }
    if (containerStat.isFile()) {
      targets.set(containerPath, "file");
      continue;
    }
    if (!containerStat.isDirectory()) {
      continue;
    }
    targets.set(containerReal, "skills-dir");

    if (skillTarget.singleSkill) {
      targets.set(path.join(containerReal, SKILL_FILENAME), "file");
    }

    let children: Dirent[];
    try {
      children = readdirSync(containerReal, { withFileTypes: true });
    } catch {
      // Ignore races if the skills container disappears while enumerating.
      continue;
    }
    for (const child of children) {
      const childPath = path.join(containerReal, child.name);
      const childReal = resolveContainedReal(rootReal, childPath);
      if (childReal === null) {
        continue;
      }
      let childStat: Stats;
      try {
        childStat = statSync(childReal);
      } catch {
        continue;
      }
      if (!childStat.isDirectory()) {
        continue;
      }
      targets.set(childPath, "skill-child-dir");
      targets.set(path.join(childPath, SKILL_FILENAME), "file");
    }
  }

  return targets;
}

/** Lightweight `(path, size, mtimeMs)` fingerprint of one local-link target's watched entries. */
function computeTargetFingerprint(entry: WatchEntry): string {
  if (!existsSync(entry.dirPath)) {
    return "missing";
  }
  const targets = listTargetWatches(entry);
  const parts: string[] = ["exists"];
  for (const [targetPath, kind] of targets) {
    const rel =
      path.relative(entry.dirPath, targetPath).replaceAll("\\", "/") || ".";
    try {
      const stat = lstatSync(targetPath);
      if (kind === "file") {
        parts.push(`f:${rel}:${stat.size}:${Math.trunc(stat.mtimeMs)}`);
      } else {
        parts.push(`d:${rel}`);
      }
    } catch {
      parts.push(`x:${rel}`);
    }
  }
  return parts.toSorted().join("|");
}

function isRelevantRootEvent(
  entry: WatchEntry,
  filename: string | null
): boolean {
  if (filename === null || filename === "") {
    return true;
  }
  if (isWatchedPluginFileEvent(filename)) {
    return true;
  }
  const normalized = filename.replaceAll("\\", "/");
  const targets = [
    ...entry.watchFiles,
    ...entry.skills.map((skill) => skill.path),
  ];
  for (const target of targets) {
    const rel = path.relative(entry.dirPath, target).replaceAll("\\", "/");
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
      continue;
    }
    const [first] = rel.split("/");
    if (first === undefined) {
      continue;
    }
    if (
      normalized === rel ||
      normalized === first ||
      normalized.startsWith(`${first}/`)
    ) {
      return true;
    }
  }
  return false;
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
        const fingerprint = computeTargetFingerprint(entry);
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
      entry.lastFingerprint = computeTargetFingerprint(entry);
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
          if (isRelevantRootEvent(entry, filename)) {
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
    const desired = listTargetWatches(entry);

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
    watchDirectory(
      installId: string,
      dirPath: string,
      targets?: LocalLinkWatchTargets
    ): void {
      if (closed) {
        return;
      }
      const normalized = normalizeWatchTargets(dirPath, targets);
      const existing = entries.get(installId);
      if (existing) {
        if (existing.dirPath === dirPath) {
          existing.skills = normalized.skills;
          existing.watchFiles = normalized.files;
          existing.lastExists = existsSync(dirPath);
          existing.lastFingerprint = computeTargetFingerprint(existing);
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
        skills: normalized.skills,
        watchFiles: normalized.files,
        lastExists: existsSync(dirPath),
        lastFingerprint: "",
        parentWatcher: null,
        watchers: new Map(),
        timer: null,
      };
      entry.lastFingerprint = computeTargetFingerprint(entry);
      entries.set(installId, entry);
      attachParentWatcher(installId, entry);
      syncWatchers(installId, entry);
      ensurePollRunning();
    },

    updateWatchTargets(
      installId: string,
      targets: LocalLinkWatchTargets
    ): void {
      const entry = entries.get(installId);
      if (closed || !entry) {
        return;
      }
      const normalized = normalizeWatchTargets(entry.dirPath, targets);
      entry.skills = normalized.skills;
      entry.watchFiles = normalized.files;
      entry.lastExists = existsSync(entry.dirPath);
      entry.lastFingerprint = computeTargetFingerprint(entry);
      syncWatchers(installId, entry);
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
