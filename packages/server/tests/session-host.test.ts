import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { AgentRunnerError, NothingToCompactError } from "@workspace/agent";
import type { AgentUserTurn, InboxItem } from "@workspace/agent-client";
import { ModelEffort } from "@workspace/shared/constants";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { ApiError } from "../src/errors";
import type { AppRouterClient } from "../src/routers/index";
import type { ConfiguredModel } from "../src/routers/settings/settings.schema";
import type {
  SessionHost,
  SessionHostDependencies,
  SessionHostRunner,
  SessionHostStore,
  SessionSandboxPort,
} from "../src/session/host";
import type { SQLiteStore } from "../src/storage/sqlite-store";

// `@workspace/db` opens its connection from `DATABASE_URL` on import, so pick the temp DB first.
const dir = mkdtempSync(path.join(tmpdir(), "aify-session-host-"));
process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
process.env.HOME = dir;

const API_TOKEN = "test-api-token";
const MODEL_REF = { providerId: "test-provider", modelId: "test-model" };

let createSessionHostFn: (deps: SessionHostDependencies) => SessionHost;
let client: AppRouterClient;
let realStore: SQLiteStore;

function configuredModel(
  input: readonly ("text" | "image" | "audio" | "video" | "pdf")[],
  options: { reasoning?: boolean } = {}
): ConfiguredModel {
  return {
    ref: MODEL_REF,
    provider: {
      id: MODEL_REF.providerId,
      name: "Test",
      protocol: "openai-chat",
      baseURL: "https://example.test/v1",
      apiKey: "test",
      active: true,
      models: [],
    },
    model: {
      id: MODEL_REF.modelId,
      name: "Test",
      active: true,
      modalities: { input: [...input], output: ["text"] },
      limit: { context: 128_000 },
      ...(options.reasoning === undefined
        ? {}
        : { reasoning: options.reasoning }),
    },
  };
}

function makeUserTurn(mediaType?: string): AgentUserTurn {
  return {
    id: "turn-1",
    type: "user",
    createdAt: 0,
    status: "done",
    content: [
      {
        id: "step-1",
        type: "user",
        createdAt: 0,
        status: "done",
        content: [
          ...(mediaType
            ? [{ type: "file" as const, mediaType, url: "data:x" }]
            : []),
          { type: "text", text: "hi", createdAt: 0 },
        ],
      },
    ],
  };
}

function fakeInboxItem(sessionId: string): InboxItem {
  return {
    seq: 0,
    id: "inbox-1",
    sessionId,
    kind: "user-message",
    dedupeKey: "dedupe-1",
    deliverAt: "run-boundary",
    content: makeUserTurn(),
    payload: { model: MODEL_REF },
    createdAt: 0,
  };
}

function createDeps(overrides: Partial<SessionHostDependencies> = {}) {
  const runnerMocks = {
    start: vi.fn<SessionHostRunner["start"]>(() =>
      Promise.resolve({ recovered: [], woken: [], failures: [] })
    ),
    shutdown: vi.fn<SessionHostRunner["shutdown"]>(() => Promise.resolve()),
    createSession: vi.fn<SessionHostRunner["createSession"]>(() =>
      Promise.resolve()
    ),
    enqueue: vi.fn<SessionHostRunner["enqueue"]>((input) =>
      Promise.resolve(fakeInboxItem(input.sessionId))
    ),
    resume: vi.fn<SessionHostRunner["resume"]>(() =>
      Promise.resolve({ status: "held" as const, awaitingToolApprovals: 1 })
    ),
    wakeAfterPause: vi.fn<SessionHostRunner["wakeAfterPause"]>(() => {}),
    stop: vi.fn<SessionHostRunner["stop"]>(() =>
      Promise.resolve({ aborted: true })
    ),
    fork: vi.fn<SessionHostRunner["fork"]>(() =>
      Promise.resolve({ sessionId: "forked-1" })
    ),
    compact: vi.fn<SessionHostRunner["compact"]>(() =>
      Promise.resolve({ activeStreamId: "stream-1" })
    ),
    delete: vi.fn<SessionHostRunner["delete"]>((sessionId) =>
      Promise.resolve({ removed: true, sessionIds: [sessionId] })
    ),
    subscribe: vi.fn<SessionHostRunner["subscribe"]>(
      () => new ReadableStream()
    ),
    isSessionBusy: vi.fn<SessionHostRunner["isSessionBusy"]>(() => false),
  };

  const storeMocks = {
    getSessionById: vi.fn<SessionHostStore["getSessionById"]>(() =>
      Promise.resolve({
        botId: "default",
        projectId: null,
        approvalPolicy: "edit" as const,
      })
    ),
    findSessionRow: vi.fn<SessionHostStore["findSessionRow"]>(() =>
      Promise.resolve(null)
    ),
    updateSessionById: vi.fn<SessionHostStore["updateSessionById"]>(() =>
      Promise.resolve(1)
    ),
    setSessionApprovalPolicy: vi.fn<
      SessionHostStore["setSessionApprovalPolicy"]
    >(() => Promise.resolve(1)),
    markSessionRead: vi.fn<SessionHostStore["markSessionRead"]>(() =>
      Promise.resolve(1)
    ),
  };

  const sandboxMocks = {
    release: vi.fn<SessionSandboxPort["release"]>(() => Promise.resolve()),
    clear: vi.fn<SessionSandboxPort["clear"]>(() => Promise.resolve()),
  };

  const loggerMocks = {
    warn: vi.fn<(message: string, error?: unknown) => void>(() => {}),
  };

  const deps: SessionHostDependencies = {
    runner: runnerMocks,
    store: storeMocks,
    sandboxes: sandboxMocks,
    findConfiguredModel: vi.fn<
      NonNullable<SessionHostDependencies["findConfiguredModel"]>
    >(() => Promise.resolve(configuredModel(["text"]))),
    resolveBotForRun: vi.fn<
      NonNullable<SessionHostDependencies["resolveBotForRun"]>
    >((botId = "default") =>
      Promise.resolve({
        id: botId,
        defaultProjectId: null,
        defaultApprovalPolicy: "edit" as const,
      })
    ),
    findProjectById: vi.fn<
      NonNullable<SessionHostDependencies["findProjectById"]>
    >((id) => Promise.resolve({ id })),
    logger: loggerMocks,
    ...overrides,
  };

  return {
    deps,
    runnerMocks,
    storeMocks,
    sandboxMocks,
    loggerMocks,
    host: createSessionHostFn(deps),
  };
}

describe("session host", () => {
  beforeAll(async () => {
    const { migrateDb } = await import("@workspace/db");
    await migrateDb();

    const { createSessionHost } = await import("../src/session/host");
    createSessionHostFn = createSessionHost;

    const { createApp } = await import("../src/app");
    const app = createApp({ apiToken: () => API_TOKEN });

    const storeModule = await import("../src/storage/sqlite-store");
    realStore = new storeModule.SQLiteStore();

    client = createORPCClient(
      new RPCLink({
        url: "http://aify.test/api/rpc",
        headers: { authorization: `Bearer ${API_TOKEN}` },
        fetch: async (request) => await app.request(request),
      })
    );
  });

  afterAll(async () => {
    const { closeDb } = await import("@workspace/db");
    closeDb();
    rmSync(dir, { recursive: true, force: true });
  });

  describe("Model Ref and Input Kind admission", () => {
    test("rejects an unconfigured model on createSession, enqueueInboxItem, and compactSession", async () => {
      const { host } = createDeps({
        findConfiguredModel: vi.fn<
          NonNullable<SessionHostDependencies["findConfiguredModel"]>
        >(() => Promise.resolve(undefined as ConfiguredModel | undefined)),
      });

      await expect(
        host.createSession({
          sessionId: "s-missing-model",
          turns: [makeUserTurn()],
          model: MODEL_REF,
        })
      ).rejects.toMatchObject({ code: "MODEL_NOT_FOUND" });

      await expect(
        host.enqueueInboxItem({
          sessionId: "s-missing-model",
          dedupeKey: "k1",
          mode: "followup",
          turn: makeUserTurn(),
          model: MODEL_REF,
        })
      ).rejects.toMatchObject({ code: "MODEL_NOT_FOUND" });

      await expect(
        host.compactSession("s-missing-model", MODEL_REF)
      ).rejects.toMatchObject({ code: "MODEL_NOT_FOUND" });
    });

    test("rejects unsupported Input Kind on both createSession and enqueueInboxItem", async () => {
      const { host, runnerMocks, storeMocks } = createDeps({
        findConfiguredModel: vi.fn<
          NonNullable<SessionHostDependencies["findConfiguredModel"]>
        >(() => Promise.resolve(configuredModel(["text"]))),
      });

      await expect(
        host.createSession({
          sessionId: "s-img",
          turns: [makeUserTurn("image/png")],
          model: MODEL_REF,
        })
      ).rejects.toMatchObject({
        code: "MODEL_UNSUPPORTED_INPUT",
        data: { kind: "image" },
      });

      await expect(
        host.enqueueInboxItem({
          sessionId: "s-img",
          dedupeKey: "k-img",
          mode: "followup",
          turn: makeUserTurn("image/png"),
          model: MODEL_REF,
        })
      ).rejects.toMatchObject({
        code: "MODEL_UNSUPPORTED_INPUT",
        data: { kind: "image" },
      });

      // Model and Input Kind admission runs before loading session state or enqueuing.
      expect(storeMocks.getSessionById).not.toHaveBeenCalled();
      expect(runnerMocks.enqueue).not.toHaveBeenCalled();
    });

    test("accepts supported media and plain text, and filters reasoning effort", async () => {
      const { host: imageHost, runnerMocks: imageRunner } = createDeps({
        findConfiguredModel: vi.fn<
          NonNullable<SessionHostDependencies["findConfiguredModel"]>
        >(() =>
          Promise.resolve(
            configuredModel(["text", "image"], { reasoning: true })
          )
        ),
      });

      await imageHost.enqueueInboxItem({
        sessionId: "s-ok",
        dedupeKey: "k-ok",
        mode: "followup",
        turn: makeUserTurn("image/png"),
        model: MODEL_REF,
        modelEffort: ModelEffort.High,
      });

      expect(imageRunner.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({ effort: ModelEffort.High })
      );

      const {
        host: noReasonHost,
        runnerMocks: noReasonRunner,
        storeMocks: noReasonStore,
      } = createDeps({
        findConfiguredModel: vi.fn<
          NonNullable<SessionHostDependencies["findConfiguredModel"]>
        >(() =>
          Promise.resolve(configuredModel(["text"], { reasoning: false }))
        ),
      });
      noReasonStore.getSessionById.mockResolvedValue(null);

      await noReasonHost.createSession({
        sessionId: "s-no-reason",
        turns: [makeUserTurn()],
        model: MODEL_REF,
        modelEffort: ModelEffort.Ultra,
      });

      expect(noReasonRunner.enqueue).toHaveBeenCalledWith(
        expect.not.objectContaining({ effort: expect.anything() })
      );

      await noReasonHost.createSession({
        sessionId: "s-unknown-effort",
        turns: [makeUserTurn()],
        model: MODEL_REF,
        modelEffort: "not-a-tier",
      });

      expect(noReasonRunner.enqueue).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ effort: expect.anything() })
      );
    });

    test("keeps existing session project binding on enqueueInboxItem", async () => {
      const { host, runnerMocks, storeMocks } = createDeps();
      storeMocks.getSessionById.mockResolvedValueOnce({
        botId: "default",
        projectId: null,
        approvalPolicy: "edit",
      });

      await host.enqueueInboxItem({
        sessionId: "s-detached",
        dedupeKey: "k-detached",
        mode: "followup",
        turn: makeUserTurn(),
        model: MODEL_REF,
      });

      expect(runnerMocks.enqueue).toHaveBeenCalledWith(
        expect.not.objectContaining({ projectId: expect.anything() })
      );
    });
  });

  describe("runner error translation", () => {
    test("maps AgentRunnerError and NothingToCompactError into ApiError across all runner entries", async () => {
      const { host, runnerMocks } = createDeps();

      runnerMocks.createSession.mockRejectedValueOnce(
        new AgentRunnerError("SESSION_NOT_FOUND", { sessionId: "s-gone" })
      );
      await expect(
        host.createSession({
          sessionId: "s-gone",
          turns: [makeUserTurn()],
          model: MODEL_REF,
        })
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError &&
          error.code === "SESSION_NOT_FOUND" &&
          (error.data as { sessionId?: string } | undefined)?.sessionId ===
            "s-gone"
      );

      runnerMocks.enqueue.mockRejectedValueOnce(
        new AgentRunnerError("SESSION_NOT_FOUND", { sessionId: "s-race" })
      );
      await expect(
        host.enqueueInboxItem({
          sessionId: "s-race",
          dedupeKey: "k-race",
          mode: "followup",
          turn: makeUserTurn(),
          model: MODEL_REF,
        })
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError && error.code === "SESSION_NOT_FOUND"
      );

      runnerMocks.compact.mockRejectedValueOnce(new NothingToCompactError());
      await expect(
        host.compactSession("s-compact", MODEL_REF)
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError && error.code === "NOTHING_TO_COMPACT"
      );

      runnerMocks.fork.mockRejectedValueOnce(
        new AgentRunnerError("NOTHING_TO_FORK")
      );
      await expect(host.forkSession("s-fork")).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError && error.code === "NOTHING_TO_FORK"
      );

      runnerMocks.delete.mockRejectedValueOnce(
        new AgentRunnerError("SESSION_BUSY", {
          sessionId: "s-busy",
          reason: "running",
        })
      );
      await expect(host.deleteSession("s-busy")).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError &&
          error.code === "SESSION_BUSY" &&
          (error.data as { reason?: string } | undefined)?.reason === "running"
      );
    });
  });

  describe("sandbox lifecycle and deleted guards", () => {
    test("releases sandboxes for the full deleted subtree and tolerates release errors", async () => {
      const { host, runnerMocks, sandboxMocks, loggerMocks } = createDeps();
      runnerMocks.delete.mockResolvedValueOnce({
        removed: true,
        sessionIds: ["parent-1", "child-1", "grandchild-1"],
      });
      sandboxMocks.release
        .mockResolvedValueOnce()
        .mockRejectedValueOnce(new Error("dispose failed"))
        .mockResolvedValueOnce();

      const result = await host.deleteSession("parent-1");

      expect(result).toStrictEqual({
        sessionId: "parent-1",
        removed: true,
        sessionIds: ["parent-1", "child-1", "grandchild-1"],
      });
      expect(sandboxMocks.release.mock.calls).toStrictEqual([
        ["parent-1"],
        ["child-1"],
        ["grandchild-1"],
      ]);
      expect(loggerMocks.warn).toHaveBeenCalledOnce();
    });

    test("skips sandbox release when deleteSession returns removed false", async () => {
      const { host, runnerMocks, sandboxMocks } = createDeps();
      runnerMocks.delete.mockResolvedValueOnce({
        removed: false,
        sessionIds: [],
      });

      const result = await host.deleteSession("missing");

      expect(result).toStrictEqual({
        sessionId: "missing",
        removed: false,
        sessionIds: [],
      });
      expect(sandboxMocks.release).not.toHaveBeenCalled();
    });

    test("shutdown drains the runner before clearing session sandboxes", async () => {
      const order: string[] = [];
      let releaseRunner!: () => void;
      const { host, runnerMocks, sandboxMocks } = createDeps();

      runnerMocks.shutdown.mockImplementationOnce(
        async () =>
          await new Promise<void>((resolve) => {
            releaseRunner = () => {
              order.push("runner.shutdown");
              resolve();
            };
          })
      );
      sandboxMocks.clear.mockImplementationOnce(() => {
        order.push("sandboxes.clear");
        return Promise.resolve();
      });

      const pending = host.shutdown();
      await Promise.resolve();
      expect(sandboxMocks.clear).not.toHaveBeenCalled();

      releaseRunner();
      await pending;

      expect(order).toStrictEqual(["runner.shutdown", "sandboxes.clear"]);
    });

    test("renameSession and setApprovalPolicy throw SESSION_NOT_FOUND on 0 affected rows", async () => {
      const { host, storeMocks } = createDeps();
      storeMocks.updateSessionById.mockResolvedValueOnce(0);
      storeMocks.setSessionApprovalPolicy.mockResolvedValueOnce(0);

      await expect(
        host.renameSession("deleted-s", "New title")
      ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });

      await expect(
        host.setApprovalPolicy("deleted-s", "readonly")
      ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
    });

    test("subscribeEvents rejects soft-deleted rows and allows unpersisted sessions", async () => {
      const { host, storeMocks, runnerMocks } = createDeps();

      storeMocks.findSessionRow.mockResolvedValueOnce({
        deletedAt: new Date(),
      });
      await expect(host.subscribeEvents("deleted-s")).rejects.toMatchObject({
        code: "SESSION_NOT_FOUND",
      });
      expect(runnerMocks.subscribe).not.toHaveBeenCalled();

      storeMocks.findSessionRow.mockResolvedValueOnce(null);
      await host.subscribeEvents("brand-new");
      expect(runnerMocks.subscribe).toHaveBeenCalledWith(
        "brand-new",
        undefined
      );
    });
  });

  describe("oRPC transport integration", () => {
    test("enqueueInboxItem rejects unsupported Input Kind and deleted sessions, and updateSession rejects deleted sessions", async () => {
      await client.setting.update({
        providers: [
          {
            id: MODEL_REF.providerId,
            name: "Test",
            protocol: "openai-chat",
            baseURL: "http://127.0.0.1:9/v1",
            apiKey: "test",
            active: true,
            models: [
              {
                id: MODEL_REF.modelId,
                name: "Test",
                active: true,
                modalities: { input: ["text"], output: ["text"] },
              },
            ],
          },
        ],
      });

      await realStore.saveSession({
        id: "route-live",
        title: "Live",
        metadata: {},
      });

      await expect(
        client.session.enqueueInboxItem({
          sessionId: "route-live",
          dedupeKey: "img-1",
          mode: "followup",
          turn: makeUserTurn("image/png"),
          model: MODEL_REF,
        })
      ).rejects.toMatchObject({
        code: "MODEL_UNSUPPORTED_INPUT",
        data: { kind: "image" },
      });

      await client.session.deleteSession({ sessionId: "route-live" });

      await expect(
        client.session.enqueueInboxItem({
          sessionId: "route-live",
          dedupeKey: "txt-1",
          mode: "followup",
          turn: makeUserTurn(),
          model: MODEL_REF,
        })
      ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });

      await expect(
        client.session.updateSession({
          sessionId: "route-live",
          title: "Renamed after delete",
        })
      ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
    });
  });
});
