/**
 * Automatic Ground-Truth Dreaming service.
 *
 * Reads settled main-session transcripts past each session's Dreaming
 * watermark once per batch, checks and repairs Memory Notes across `operator`,
 * `bot`, and `project` scopes, trims Memory Indexes, and never alters
 * `PINNED.md` (enforced by `ScopedMemoryStore` for `caller === "dream"`).
 *
 * Runs automatically when sessions sit idle or before Compaction, or manually
 * from `/settings/memory`.
 *
 * @module
 */

import type { MemoryDreamOutcome, RunDreamingInput } from "@workspace/agent";
import type {
  MemoryDreamRun,
  MemoryDreamRunScope,
  MemoryDreamTrigger,
  MemoryScope,
  MemoryScopeRef,
} from "@workspace/agent-client";
import type { TurnRecord } from "@workspace/agent/store";
import type { ModelEffort } from "@workspace/shared/constants";
import { logger as defaultLogger } from "@workspace/shared/logger";
import type { ModelRef } from "@workspace/shared/model";

import { ApiError } from "../../errors";
import type { BotRepository } from "../../routers/bot/bot.repository";
import { resolveBotForRun } from "../../routers/bot/bot.service";
import type { SettingsService } from "../../routers/settings/settings.service";
import type { SQLiteStore } from "../../storage/sqlite-store";
import { recallTextOf } from "../../storage/transcript-index";
import type { MemorySnapshotFreezer } from "../snapshot-freezer";
import type {
  DreamCandidateSession,
  DreamRunRepository,
} from "./dream-run.repository";
import type { ScopedMemoryStore } from "./scoped-memory-store";
import {
  diffScopedHashes,
  PinnedMemoryProtectedError,
  scopeKey,
} from "./scoped-memory-store";

const DEFAULT_IDLE_THRESHOLD_MS = 15 * 60 * 1000;
const DEFAULT_SCAN_INTERVAL_MS = 2 * 60 * 1000;
const DEFAULT_MIN_DELTA_CHARS = 200;
const MAX_EXCERPT_CHARS_PER_TURN = 1600;

export interface DreamingServiceDeps {
  readonly repo: DreamRunRepository;
  readonly store: ScopedMemoryStore;
  readonly freezer: MemorySnapshotFreezer;
  readonly bots: BotRepository;
  readonly settings: Pick<SettingsService, "getUserSettings">;
  readonly sessions: Pick<SQLiteStore, "getBranchTurns" | "getSessionById">;
  readonly runner: {
    runDreaming(input: RunDreamingInput): Promise<MemoryDreamOutcome>;
  };
  readonly logger?: { warn(message: string, error?: unknown): void };
  readonly now?: () => number;
  readonly idleThresholdMs?: number;
  readonly scanIntervalMs?: number;
  readonly minDeltaChars?: number;
}

interface SessionDelta {
  readonly session: DreamCandidateSession;
  readonly newWatermark: number;
  readonly effectiveChars: number;
  readonly toolCalls: number;
  readonly excerptLines: string[];
}

function countToolCalls(turns: readonly TurnRecord[]): number {
  let count = 0;
  for (const turn of turns) {
    if (turn.content.type !== "assistant") {
      continue;
    }
    for (const step of turn.content.content) {
      for (const part of step.content) {
        if ((part as { type?: unknown }).type === "tool-call") {
          count += 1;
        }
      }
    }
  }
  return count;
}

function formatDeltaTurns(turns: readonly TurnRecord[]): {
  effectiveChars: number;
  toolCalls: number;
  excerptLines: string[];
} {
  let effectiveChars = 0;
  const excerptLines: string[] = [];

  for (const record of turns) {
    const text = recallTextOf(record.content).trim();
    if (text.length === 0) {
      continue;
    }
    effectiveChars += text.length;
    const bounded =
      text.length > MAX_EXCERPT_CHARS_PER_TURN
        ? `${text.slice(0, MAX_EXCERPT_CHARS_PER_TURN)}…`
        : text;
    excerptLines.push(`[${record.type}] ${bounded}`);
  }

  return {
    effectiveChars,
    toolCalls: countToolCalls(turns),
    excerptLines,
  };
}

function buildDreamPrompt(input: {
  deltas: readonly SessionDelta[];
  scopes: readonly MemoryScopeRef[];
  timeZone: string | null;
}): string {
  const scopeDesc = input.scopes
    .map((ref) => `- ${ref.scope} (id: ${ref.scopeId})`)
    .join("\n");
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: input.timeZone ?? undefined,
  }).format(new Date());

  const sessionBlocks = input.deltas.map((delta) => {
    const header = `### Session "${delta.session.title || delta.session.id}" (id: ${delta.session.id}, updated: ${delta.session.updatedAt.toISOString()}, bot: ${delta.session.botId}${delta.session.projectId ? `, project: ${delta.session.projectId}` : ""})`;
    const body =
      delta.excerptLines.length > 0
        ? delta.excerptLines.join("\n")
        : "(No new turns; review existing notes for stale or unlinked entries.)";
    return `${header}\n${body}`;
  });

  return [
    `You are running background Dreaming on ${today}.`,
    "",
    "Active Memory Scopes for this pass:",
    scopeDesc,
    "",
    "Rules:",
    "- Read existing PINNED.md, MEMORY.md, and relevant topic notes with memory-list / memory-read before making changes.",
    "- Verify notes against the ground-truth session excerpts below (and read-transcript if you need exact context). Fix inaccuracies and remove stale items.",
    "- Route each durable fact to its true scope: 'operator' for cross-Bot preferences/habits, 'bot' for this Bot's methods, 'project' for repository architecture, rules, and findings.",
    "- Organize complex knowledge into linked topic .md files and keep MEMORY.md a compact map.",
    "- PINNED.md is READ-ONLY during Dreaming. Never attempt to write, edit, or delete PINNED.md.",
    "",
    ...(sessionBlocks.length > 0
      ? ["Sessions with new activity:", ...sessionBlocks]
      : [
          "No new session turns; verify and tidy existing notes in the active scopes.",
        ]),
    "",
    "When finished, reply with a concise summary of what changed.",
  ].join("\n");
}

function batchScopeRefs(
  deltas: readonly SessionDelta[],
  explicitScope?: MemoryScopeRef
): MemoryScopeRef[] {
  const seen = new Map<string, MemoryScopeRef>();
  const add = (ref: MemoryScopeRef): void => {
    seen.set(scopeKey(ref), ref);
  };

  add({ scope: "operator", scopeId: "operator" });
  if (explicitScope !== undefined) {
    add(explicitScope);
  }
  for (const delta of deltas) {
    add({ scope: "bot", scopeId: delta.session.botId });
    if (delta.session.projectId !== null) {
      add({ scope: "project", scopeId: delta.session.projectId });
    }
  }
  return [...seen.values()];
}

/** Create the automatic Dreaming service. */
export function createDreamingService(deps: DreamingServiceDeps) {
  const logger = deps.logger ?? defaultLogger;
  const now = deps.now ?? Date.now;
  const idleThresholdMs = deps.idleThresholdMs ?? DEFAULT_IDLE_THRESHOLD_MS;
  const scanIntervalMs = deps.scanIntervalMs ?? DEFAULT_SCAN_INTERVAL_MS;
  const minDeltaChars = deps.minDeltaChars ?? DEFAULT_MIN_DELTA_CHARS;

  const activeScopes = new Set<string>();
  const activeControllers = new Set<AbortController>();
  const pendingTasks = new Set<Promise<unknown>>();
  const pendingPreCompact = new Set<string>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let scanning = false;

  const track = <T>(promise: Promise<T>): Promise<T> => {
    pendingTasks.add(promise);
    void promise.finally(() => {
      pendingTasks.delete(promise);
    });
    return promise;
  };

  const resolveModelForBatch = async (
    botId: string
  ): Promise<{
    model: ModelRef;
    effort?: ModelEffort;
    timeZone: string | null;
  } | null> => {
    const settings = await deps.settings.getUserSettings();
    const bot = await resolveBotForRun(deps.bots, botId).catch(() => null);
    const model =
      settings.memoryModel ?? bot?.defaultModel ?? settings.defaultModel;
    if (model === null) {
      return null;
    }

    const effort =
      settings.memoryModel === null && bot?.defaultEffort !== null
        ? (bot?.defaultEffort ?? undefined)
        : undefined;

    return {
      model,
      ...(effort === undefined ? {} : { effort }),
      timeZone: settings.timeZone,
    };
  };

  const computeDelta = async (
    candidate: DreamCandidateSession
  ): Promise<SessionDelta | null> => {
    // Re-check live session row right before reading so we never race a newly started run.
    const live = await deps.sessions.getSessionById(candidate.id);
    if (
      live === null ||
      live.deletedAt !== null ||
      live.activeStreamId !== null ||
      live.status === "running" ||
      live.status === "wait_review"
    ) {
      return null;
    }

    const branch = await deps.sessions.getBranchTurns(candidate.id);
    const watermark = await deps.freezer.getDreamedWatermark(candidate.id);
    const undreamed = branch
      .slice(watermark)
      .filter(
        (record) =>
          record.status === "done" &&
          (record.type === "user" || record.type === "assistant")
      );
    if (undreamed.length === 0) {
      return null;
    }

    const formatted = formatDeltaTurns(undreamed);
    return {
      session: candidate,
      newWatermark: branch.length,
      ...formatted,
    };
  };

  const executeBatch = async (input: {
    trigger: MemoryDreamTrigger;
    deltas: readonly SessionDelta[];
    runScope: MemoryDreamRunScope;
    runScopeId: string;
    hostBotId: string;
    hostProjectId?: string;
    explicitScope?: MemoryScopeRef;
  }): Promise<MemoryDreamRun | null> => {
    const scopeRefs = batchScopeRefs(input.deltas, input.explicitScope);
    const keys = scopeRefs.map(scopeKey);
    const busyKey = keys.find((key) => activeScopes.has(key));
    if (busyKey !== undefined) {
      if (input.trigger === "manual") {
        throw new ApiError("MEMORY_DREAM_BUSY", {
          data: { scope: input.runScope, scopeId: input.runScopeId },
        });
      }
      return null;
    }

    for (const key of keys) {
      activeScopes.add(key);
    }
    const controller = new AbortController();
    activeControllers.add(controller);

    try {
      // Apply minimum delta gate for automatic triggers to avoid empty/trivial LLM calls.
      if (input.trigger !== "manual") {
        const totalChars = input.deltas.reduce(
          (sum, item) => sum + item.effectiveChars,
          0
        );
        const totalTools = input.deltas.reduce(
          (sum, item) => sum + item.toolCalls,
          0
        );
        if (totalChars < minDeltaChars && totalTools === 0) {
          const created = await deps.repo.create({
            scope: input.runScope,
            scopeId: input.runScopeId,
            trigger: input.trigger,
            sessionIds: input.deltas.map((d) => d.session.id),
            startedAt: new Date(now()),
          });
          for (const delta of input.deltas) {
            await deps.freezer.advanceDreamedWatermark(
              delta.session.id,
              delta.newWatermark
            );
          }
          return await deps.repo.finish(created.id, {
            status: "skipped",
            changedFiles: [],
            summary: "Skipped below minimum content threshold.",
            finishedAt: new Date(now()),
          });
        }
      }

      const modelConfig = await resolveModelForBatch(input.hostBotId);
      if (modelConfig === null) {
        if (input.trigger === "manual") {
          throw new ApiError("MODEL_NOT_FOUND", {
            data: { providerId: "", modelId: "" },
          });
        }
        return null;
      }

      const runRow = await deps.repo.create({
        scope: input.runScope,
        scopeId: input.runScopeId,
        trigger: input.trigger,
        sessionIds: input.deltas.map((d) => d.session.id),
        modelProviderId: modelConfig.model.providerId,
        modelId: modelConfig.model.modelId,
        startedAt: new Date(now()),
      });

      let beforeHashes: Map<string, string> | undefined;
      try {
        beforeHashes = deps.store.snapshotHashes(scopeRefs);
        const prompt = buildDreamPrompt({
          deltas: input.deltas,
          scopes: scopeRefs,
          timeZone: modelConfig.timeZone,
        });

        const outcome = await deps.runner.runDreaming({
          botId: input.hostBotId,
          ...(input.hostProjectId === undefined
            ? {}
            : { projectId: input.hostProjectId }),
          model: modelConfig.model,
          ...(modelConfig.effort === undefined
            ? {}
            : { effort: modelConfig.effort }),
          prompt,
          memoryScopes: scopeRefs,
          signal: controller.signal,
        });

        const afterHashes = deps.store.snapshotHashes(scopeRefs);
        const changedFiles = diffScopedHashes(beforeHashes, afterHashes);

        if (outcome.status === "done") {
          for (const delta of input.deltas) {
            await deps.freezer.advanceDreamedWatermark(
              delta.session.id,
              delta.newWatermark
            );
          }
          return await deps.repo.finish(runRow.id, {
            status: "done",
            changedFiles,
            usage: outcome.usage,
            summary: outcome.text || null,
            finishedAt: new Date(now()),
          });
        }

        return await deps.repo.finish(runRow.id, {
          status: "failed",
          changedFiles,
          usage: outcome.usage,
          summary: outcome.text || null,
          error:
            outcome.error ?? `Dreaming ended with status ${outcome.status}.`,
          finishedAt: new Date(now()),
        });
      } catch (error) {
        const changedFiles =
          beforeHashes === undefined
            ? []
            : diffScopedHashes(
                beforeHashes,
                deps.store.snapshotHashes(scopeRefs)
              );
        const message =
          error instanceof PinnedMemoryProtectedError
            ? error.message
            : error instanceof Error
              ? error.message
              : String(error);

        return await deps.repo.finish(runRow.id, {
          status: "failed",
          changedFiles,
          error: message,
          finishedAt: new Date(now()),
        });
      }
    } finally {
      activeControllers.delete(controller);
      for (const key of keys) {
        activeScopes.delete(key);
      }
    }
  };

  /** Scan idle main sessions and run single-pass multi-scope Dreaming batches. */
  const scanIdle = async (): Promise<MemoryDreamRun[]> => {
    if (scanning) {
      return [];
    }
    scanning = true;
    try {
      const settings = await deps.settings.getUserSettings();
      if (!settings.memoryEnabled || !settings.memoryAutoDream) {
        pendingPreCompact.clear();
        return [];
      }

      const runs: MemoryDreamRun[] = [];
      for (const sessionId of pendingPreCompact) {
        const run = await runPendingPreCompact(sessionId);
        if (run !== null) {
          runs.push(run);
        }
      }

      const candidates = await deps.repo.listIdleMainSessions({
        idleBeforeMs: now() - idleThresholdMs,
      });
      if (candidates.length === 0) {
        return runs;
      }

      const groups = new Map<string, SessionDelta[]>();
      for (const candidate of candidates) {
        const delta = await computeDelta(candidate);
        if (delta === null) {
          continue;
        }
        const groupKey = `${candidate.botId}\u0000${candidate.projectId ?? ""}`;
        const list = groups.get(groupKey) ?? [];
        list.push(delta);
        groups.set(groupKey, list);
      }

      for (const deltas of groups.values()) {
        const [first] = deltas;
        if (first === undefined) {
          continue;
        }
        const run = await executeBatch({
          trigger: "idle",
          deltas,
          runScope: deltas.some((d) => d.session.projectId !== null)
            ? "batch"
            : "bot",
          runScopeId: first.session.projectId ?? first.session.botId,
          hostBotId: first.session.botId,
          ...(first.session.projectId === null
            ? {}
            : { hostProjectId: first.session.projectId }),
        });
        if (run !== null) {
          runs.push(run);
        }
      }
      return runs;
    } catch (error) {
      logger.warn("[memory] idle dreaming scan failed", error);
      return [];
    } finally {
      scanning = false;
    }
  };

  const runForSessionOutcome = async (
    sessionId: string,
    trigger: Exclude<MemoryDreamTrigger, "manual">
  ): Promise<{ run: MemoryDreamRun | null; retry: boolean }> => {
    const settings = await deps.settings.getUserSettings();
    if (!settings.memoryEnabled || !settings.memoryAutoDream) {
      return { run: null, retry: false };
    }
    const row = await deps.sessions.getSessionById(sessionId);
    if (row === null || row.kind !== "main" || row.deletedAt !== null) {
      return { run: null, retry: false };
    }
    if (
      row.activeStreamId !== null ||
      row.status === "running" ||
      row.status === "wait_review"
    ) {
      return { run: null, retry: true };
    }

    const delta = await computeDelta({
      id: row.id,
      botId: row.botId,
      projectId: row.projectId,
      title: row.title,
      updatedAt: row.updatedAt,
    });
    if (delta === null) {
      return { run: null, retry: false };
    }

    const run = await executeBatch({
      trigger,
      deltas: [delta],
      runScope: row.projectId !== null ? "project" : "bot",
      runScopeId: row.projectId ?? row.botId,
      hostBotId: row.botId,
      ...(row.projectId === null ? {} : { hostProjectId: row.projectId }),
    });
    return { run, retry: run === null };
  };

  /** Run a pre-compaction request after the session has left its active Run. */
  const runPendingPreCompact = async (
    sessionId: string
  ): Promise<MemoryDreamRun | null> => {
    if (!pendingPreCompact.has(sessionId)) {
      return null;
    }
    const outcome = await runForSessionOutcome(sessionId, "pre_compact");
    if (!outcome.retry) {
      pendingPreCompact.delete(sessionId);
    }
    return outcome.run;
  };

  /** Enqueue a non-blocking pre-compaction Dreaming pass for one session. */
  const enqueuePreCompact = (sessionId: string): void => {
    pendingPreCompact.add(sessionId);
  };

  /** Drain one queued pre-compaction pass without blocking the Run teardown. */
  const schedulePendingPreCompact = (sessionId: string): void => {
    if (!pendingPreCompact.has(sessionId)) {
      return;
    }
    void track(
      runPendingPreCompact(sessionId).catch((error: unknown) => {
        logger.warn(
          `[memory] pre-compact dreaming failed for ${sessionId}`,
          error
        );
        return null;
      })
    );
  };

  /** Trigger a manual Dreaming pass for a scope or across recent activity. */
  const triggerManual = async (input?: {
    scope?: MemoryScope;
    scopeId?: string;
    trigger?: MemoryDreamTrigger;
  }): Promise<MemoryDreamRun | null> => {
    const scope = input?.scope ?? "operator";
    const scopeId = input?.scopeId ?? "operator";
    const explicitScope: MemoryScopeRef =
      scope === "operator"
        ? { scope: "operator", scopeId: "operator" }
        : scope === "bot"
          ? { scope: "bot", scopeId }
          : { scope: "project", scopeId };

    const candidates = await deps.repo.listManualMainSessions({
      ...(input?.scope === undefined ? {} : { scope: input.scope }),
      ...(input?.scopeId === undefined ? {} : { scopeId: input.scopeId }),
    });

    const deltas: SessionDelta[] = [];
    for (const candidate of candidates) {
      const delta = await computeDelta(candidate);
      if (delta !== null) {
        deltas.push(delta);
      }
    }

    const hostBotId =
      scope === "bot" ? scopeId : (deltas[0]?.session.botId ?? "default");
    const hostProjectId =
      scope === "project"
        ? scopeId
        : (deltas[0]?.session.projectId ?? undefined);

    return await executeBatch({
      trigger: input?.trigger ?? "manual",
      deltas,
      runScope: scope,
      runScopeId: scopeId,
      hostBotId,
      ...(hostProjectId === undefined ? {} : { hostProjectId }),
      explicitScope,
    });
  };

  const start = (): void => {
    if (timer !== null) {
      return;
    }
    void track(
      deps.repo.failRunning(new Date(now())).catch((error: unknown) => {
        logger.warn(
          "[memory] failed to close interrupted Dreaming runs",
          error
        );
        return 0;
      })
    );
    timer = setInterval(() => {
      void track(scanIdle());
    }, scanIntervalMs);
    timer.unref?.();
  };

  const stop = async (): Promise<void> => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    for (const controller of activeControllers) {
      controller.abort();
    }
    if (pendingTasks.size > 0) {
      await Promise.allSettled(pendingTasks);
    }
  };

  return {
    start,
    stop,
    scanIdle,
    runPendingPreCompact,
    enqueuePreCompact,
    schedulePendingPreCompact,
    triggerManual,
  };
}

export type DreamingService = ReturnType<typeof createDreamingService>;
