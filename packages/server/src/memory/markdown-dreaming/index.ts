/**
 * Default Memory Adapter: three-scope Markdown notes with Ground-Truth Dreaming
 * and frozen session Memory Snapshots.
 *
 * All concrete Markdown storage, snapshot building, and Dreaming logic stays
 * encapsulated behind {@link MemoryAdapter}.
 *
 * @module
 */

import type { MemoryPort, TranscriptRecallPort } from "@workspace/agent";
import { MemoryExtension } from "@workspace/agent";
import type { MemoryScope, MemoryScopeRef } from "@workspace/agent-client";
import type { Database } from "@workspace/db";

import type { DataPaths } from "../../config";
import type { BotRepository } from "../../routers/bot/bot.repository";
import type { ProjectRepository } from "../../routers/project/project.repository";
import type { SettingsService } from "../../routers/settings/settings.service";
import type { SQLiteStore } from "../../storage/sqlite-store";
import type {
  MemoryAdapter,
  MemoryLifecycleEvent,
  MemoryMountInput,
} from "../adapter";
import { createMemorySnapshotFreezer } from "../snapshot-freezer";
import { createDreamRunRepository } from "./dream-run.repository";
import { createDreamingService } from "./dreaming.service";
import type { MemoryWriteCaller } from "./scoped-memory-store";
import { ScopedMemoryStore } from "./scoped-memory-store";

export interface MarkdownDreamingAdapterDeps {
  readonly db: Database;
  readonly paths: Pick<
    DataPaths,
    "getOperatorMemoryDir" | "getBotMemoryDir" | "getProjectMemoryDir"
  >;
  readonly bots: BotRepository;
  readonly projects?: Pick<ProjectRepository, "list">;
  readonly settings: Pick<SettingsService, "getUserSettings">;
  readonly store: SQLiteStore;
  readonly runner: {
    runDreaming: Parameters<
      typeof createDreamingService
    >[0]["runner"]["runDreaming"];
  };
  readonly now?: () => number;
  readonly idleThresholdMs?: number;
  readonly scanIntervalMs?: number;
  readonly minDeltaChars?: number;
}

function buildScopeRefs(botId: string, projectId?: string): MemoryScopeRef[] {
  const list: MemoryScopeRef[] = [
    { scope: "operator", scopeId: "operator" },
    { scope: "bot", scopeId: botId },
  ];
  if (projectId !== undefined) {
    list.push({ scope: "project", scopeId: projectId });
  }
  return list;
}

function requireScopeRef(
  refs: readonly MemoryScopeRef[],
  resolvedScope: MemoryScope | undefined = "bot",
  scopeId?: string
): MemoryScopeRef {
  const candidates = refs.filter((ref) => ref.scope === resolvedScope);
  if (scopeId === undefined) {
    const [only] = candidates;
    if (candidates.length === 1 && only !== undefined) {
      return only;
    }
    if (candidates.length > 1) {
      throw new Error(
        `Memory scope "${resolvedScope}" has multiple targets (${candidates.map((ref) => ref.scopeId).join(", ")}). Pass scopeId.`
      );
    }
  } else {
    const match = candidates.find((ref) => ref.scopeId === scopeId);
    if (match !== undefined) {
      return match;
    }
  }
  throw new Error(
    `Memory scope "${resolvedScope}" is unavailable in this session.`
  );
}

/** Create the default Markdown + Dreaming Memory Adapter. */
export function createMarkdownDreamingAdapter(
  deps: MarkdownDreamingAdapterDeps
): MemoryAdapter {
  const fileStore = new ScopedMemoryStore({ paths: deps.paths });
  const freezer = createMemorySnapshotFreezer(
    deps.db,
    deps.now === undefined ? undefined : { now: deps.now }
  );
  const dreamRepo = createDreamRunRepository(deps.db);
  const dreaming = createDreamingService({
    repo: dreamRepo,
    store: fileStore,
    freezer,
    bots: deps.bots,
    settings: deps.settings,
    sessions: deps.store,
    runner: deps.runner,
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.idleThresholdMs === undefined
      ? {}
      : { idleThresholdMs: deps.idleThresholdMs }),
    ...(deps.scanIntervalMs === undefined
      ? {}
      : { scanIntervalMs: deps.scanIntervalMs }),
    ...(deps.minDeltaChars === undefined
      ? {}
      : { minDeltaChars: deps.minDeltaChars }),
  });

  const createMemoryPort = (
    mount: MemoryMountInput,
    caller: MemoryWriteCaller
  ): MemoryPort => {
    const hostRefs = buildScopeRefs(mount.botId, mount.projectId);
    const list =
      mount.caller === "dream" && mount.memoryScopes !== undefined
        ? mount.memoryScopes
        : hostRefs;
    const scopes = [...new Set(list.map((ref) => ref.scope))];
    const inheritParent =
      mount.kind === "side" ||
      (mount.kind === "subagent" && mount.parentSessionId !== undefined);

    return {
      scopes,
      list: (input) => {
        if (input?.scope === undefined) {
          return Promise.resolve(
            list.flatMap((ref) =>
              fileStore
                .list(ref)
                .map((file) => ({ ...file, scopeId: ref.scopeId }))
            )
          );
        }
        const ref = requireScopeRef(list, input.scope, input.scopeId);
        return Promise.resolve(
          fileStore.list(ref).map((file) => ({ ...file, scopeId: ref.scopeId }))
        );
      },
      read: (input) => {
        const ref = requireScopeRef(list, input.scope, input.scopeId);
        return Promise.resolve(fileStore.read(ref, input));
      },
      snapshot: async (input) => {
        if (caller === "dream") {
          return null;
        }
        const prefixDigest = `${mount.prefixDigest}:${input.instructionsDigest}`;
        const resolved = await freezer.resolveFrozenSnapshot({
          sessionId: mount.sessionId,
          ...(mount.parentSessionId === undefined
            ? {}
            : { parentSessionId: mount.parentSessionId }),
          inheritParent,
          prefixDigest,
          buildFresh: () => fileStore.buildSnapshot(list),
        });
        return resolved.text;
      },
      write: (input) => {
        const ref = requireScopeRef(list, input.scope, input.scopeId);
        return fileStore.write(ref, {
          path: input.path,
          content: input.content,
          caller,
        });
      },
      edit: (input) => {
        const ref = requireScopeRef(list, input.scope, input.scopeId);
        return fileStore.edit(ref, {
          path: input.path,
          oldText: input.oldText,
          newText: input.newText,
          caller,
        });
      },
      remove: (input) => {
        const ref = requireScopeRef(list, input.scope, input.scopeId);
        return fileStore.remove(ref, {
          path: input.path,
          caller,
        });
      },
    };
  };

  const createRecallPort = (mount: MemoryMountInput): TranscriptRecallPort => ({
    search: async (input) => {
      if (
        input.scope === "project" &&
        (mount.projectId === undefined ||
          (input.projectId !== undefined &&
            input.projectId !== mount.projectId))
      ) {
        return { hits: [], total: 0 };
      }
      const requestedProjectId =
        input.scope === "project"
          ? mount.projectId
          : (input.projectId ?? mount.projectId);
      return await deps.store.transcripts.search({
        botId: mount.botId,
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        currentSessionId: mount.sessionId,
        query: input.query,
        ...(input.from === undefined ? {} : { from: input.from }),
        ...(input.to === undefined ? {} : { to: input.to }),
        ...(requestedProjectId === undefined
          ? {}
          : { projectId: requestedProjectId }),
        limit: Math.min(Math.max(input.limit ?? 10, 1), 50),
      });
    },
    read: async (input) => {
      const offset = Math.max(0, input.offset ?? 0);
      const limit = Math.min(Math.max(input.limit ?? 6, 1), 20);
      const page = await deps.store.transcripts.read({
        botId: mount.botId,
        ...(mount.projectId === undefined
          ? {}
          : { projectId: mount.projectId }),
        currentSessionId: mount.sessionId,
        sessionId: input.sessionId,
        offset,
        limit,
      });
      if (page === null) {
        throw new Error(
          `Session "${input.sessionId}" is not a settled main session accessible from this scope.`
        );
      }

      const nextOffset =
        offset + page.turns.length < page.total
          ? offset + page.turns.length
          : null;

      return {
        title: page.title,
        turns: page.turns,
        total: page.total,
        nextOffset,
      };
    },
  });

  return {
    id: "markdown-dreaming",

    mountSession: (input) => {
      if (!input.enabled) {
        return Promise.resolve(null);
      }

      const memory = createMemoryPort(input, input.caller);
      const recall = createRecallPort(input);

      return Promise.resolve(
        new MemoryExtension({
          id: "memory",
          mode: input.mode,
          caller: input.caller,
          memory,
          recall,
          ...(input.mode === "write" && input.caller === "main"
            ? {
                onPreCompact: (sessionId) => {
                  dreaming.enqueuePreCompact(sessionId);
                },
              }
            : {}),
        })
      );
    },

    onLifecycleEvent: async (event: MemoryLifecycleEvent) => {
      switch (event.type) {
        case "session.forked":
        case "session.promoted": {
          await freezer.initializeDreamedWatermark(
            event.sessionId,
            event.forkTurnSeq
          );
          break;
        }
        case "session.deleted": {
          await freezer.deleteSessionState(event.sessionId);
          break;
        }
        case "session.pre_compact": {
          dreaming.enqueuePreCompact(event.sessionId);
          break;
        }
        case "session.idle": {
          dreaming.schedulePendingPreCompact(event.sessionId);
          break;
        }
        case "turn.settled":
        case "bot.deleted":
        case "project.deleted": {
          break;
        }
        default: {
          break;
        }
      }
    },

    getSessionSnapshotBreakdown: async (sessionId) =>
      await freezer.getBreakdown(sessionId),

    triggerDreaming: async (input) => await dreaming.triggerManual(input),

    listDreamingRuns: async (input) => await dreamRepo.list(input),

    exportMarkdown: async (input) => {
      if (input?.scope !== undefined) {
        const ref: MemoryScopeRef =
          input.scope === "operator"
            ? { scope: "operator", scopeId: "operator" }
            : { scope: input.scope, scopeId: input.scopeId ?? "default" };
        return fileStore.exportMarkdown([ref]);
      }
      const bots = await deps.bots.listActive();
      const projects = deps.projects ? await deps.projects.list() : [];
      const refs: MemoryScopeRef[] = [
        { scope: "operator", scopeId: "operator" },
        ...bots.map(
          (bot): MemoryScopeRef => ({ scope: "bot", scopeId: bot.id })
        ),
        ...projects.map(
          (project): MemoryScopeRef => ({
            scope: "project",
            scopeId: project.id,
          })
        ),
      ];
      return fileStore.exportMarkdown(refs);
    },

    getScopeState: async (ref) => {
      const files = fileStore.list(ref);
      const dreams = await dreamRepo.list({
        scope: ref.scope,
        scopeId: ref.scopeId,
        limit: 10,
      });
      return {
        scope: ref.scope,
        scopeId: ref.scopeId,
        files,
        latestDream: dreams[0] ?? null,
        dreams,
      };
    },

    listScopeFiles: (ref) => Promise.resolve(fileStore.list(ref)),

    readScopeFile: (ref, path) =>
      Promise.resolve(fileStore.readWhole(ref, path)),

    writeScopeFile: async (ref, path, content, options) =>
      await fileStore.write(ref, {
        path,
        content,
        caller: "operator",
        ...(options?.createOnly === true ? { exclusive: true } : {}),
      }),

    deleteScopeFile: async (ref, path) => {
      const result = await fileStore.remove(ref, { path, caller: "operator" });
      return { path, removed: result.removed };
    },

    moveScopeFile: async (input) =>
      await fileStore.moveFile({
        from: input.from,
        fromPath: input.fromPath,
        to: input.to,
        ...(input.toPath === undefined ? {} : { toPath: input.toPath }),
        caller: "operator",
      }),

    start: () => {
      dreaming.start();
    },

    stop: async () => {
      await dreaming.stop();
    },
  };
}
