import { AgentRunnerError, NothingToCompactError } from "@workspace/agent";
import type { AgentUserTurn, InboxItem } from "@workspace/agent-client";
import { ModelEffort } from "@workspace/shared/constants";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { ApiError } from "../src/errors";
import type { ConfiguredModel } from "../src/routers/settings/settings.schema";
import { createSessionHost } from "../src/session/host";
import type {
  SessionHostDependencies,
  SessionHostRunner,
  SessionHostStore,
  SessionSandboxPort,
} from "../src/session/host";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const MODEL_REF = { providerId: "test-provider", modelId: "test-model" };

let server: TestServer;

function configuredModel(
  input: readonly ("text" | "image" | "audio" | "video" | "pdf")[],
  options: { reasoning?: boolean } = {}
): ConfiguredModel {
  return {
    ref: MODEL_REF,
    provider: {
      id: MODEL_REF.providerId,
      name: "Test",
      protocol: "chat-completions",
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
    continueInterrupted: vi.fn<SessionHostRunner["continueInterrupted"]>(() =>
      Promise.resolve({
        status: "running" as const,
        activeStreamId: "stream-1",
        settled: Promise.resolve("done" as const),
      })
    ),
    wakeAfterPause: vi.fn<SessionHostRunner["wakeAfterPause"]>(() => {}),
    stop: vi.fn<SessionHostRunner["stop"]>(() =>
      Promise.resolve({ aborted: true })
    ),
    fork: vi.fn<SessionHostRunner["fork"]>(() =>
      Promise.resolve({ sessionId: "forked-1" })
    ),
    createSideSession: vi.fn<SessionHostRunner["createSideSession"]>(() =>
      Promise.resolve({ sessionId: "side-1" })
    ),
    promoteSideSession: vi.fn<SessionHostRunner["promoteSideSession"]>(
      (sessionId) => Promise.resolve({ sessionId })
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
    listBackgroundActivities: vi.fn<
      SessionHostRunner["listBackgroundActivities"]
    >(() => Promise.resolve({ subagents: [], jobs: [], timers: [] })),
    stopSubagent: vi.fn<SessionHostRunner["stopSubagent"]>(() =>
      Promise.resolve({ stopped: false })
    ),
    respondSubagentApproval: vi.fn<
      SessionHostRunner["respondSubagentApproval"]
    >(() => Promise.resolve({ status: "resumed" })),
    killJob: vi.fn<SessionHostRunner["killJob"]>(() => ({
      outcome: "already-finished",
    })),
    streamJobOutput: vi.fn<SessionHostRunner["streamJobOutput"]>(
      () => new ReadableStream()
    ),
    cancelTimer: vi.fn<SessionHostRunner["cancelTimer"]>(() =>
      Promise.resolve({ canceled: false })
    ),
    isSessionBusy: vi.fn<SessionHostRunner["isSessionBusy"]>(() => false),
  };

  const storeMocks = {
    getSessionById: vi.fn<SessionHostStore["getSessionById"]>(() =>
      Promise.resolve({
        botId: "default",
        projectId: null,
        approvalPolicy: "edit" as const,
        activeStreamId: null,
        allowRules: [],
        status: "idle" as const,
      })
    ),
    findSessionRow: vi.fn<SessionHostStore["findSessionRow"]>(() =>
      Promise.resolve(null)
    ),
    listSideSessions: vi.fn<SessionHostStore["listSideSessions"]>(() =>
      Promise.resolve([])
    ),
    updateSessionById: vi.fn<SessionHostStore["updateSessionById"]>(() =>
      Promise.resolve(1)
    ),
    setSessionApprovalPolicy: vi.fn<
      SessionHostStore["setSessionApprovalPolicy"]
    >(() => Promise.resolve(1)),
    setSessionAllowRules: vi.fn<SessionHostStore["setSessionAllowRules"]>(() =>
      Promise.resolve(1)
    ),
    addSessionAllowRule: vi.fn<SessionHostStore["addSessionAllowRule"]>(() =>
      Promise.resolve(1)
    ),
    getBranchTurns: vi.fn<SessionHostStore["getBranchTurns"]>(() =>
      Promise.resolve([])
    ),
    markSessionRead: vi.fn<SessionHostStore["markSessionRead"]>(() =>
      Promise.resolve(1)
    ),
    appendAction: vi.fn<SessionHostStore["appendAction"]>(() =>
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
        defaultApprovalPolicy: "edit" as const,
        sandbox: {
          defaultComputerId: null,
          isolationTier: "inherit" as const,
          isolateHome: false,
        },
      })
    ),
    findProjectById: vi.fn<
      NonNullable<SessionHostDependencies["findProjectById"]>
    >((id) => Promise.resolve({ id, computerId: "local" })),
    logger: loggerMocks,
    ...overrides,
  };

  return {
    deps,
    runnerMocks,
    storeMocks,
    sandboxMocks,
    loggerMocks,
    host: createSessionHost(deps),
  };
}

describe("session host", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-session-host-");
  });

  afterAll(async () => {
    await server.close();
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

    test("forwards effort only for a known tier and a model that declares reasoning", async () => {
      const { host, runnerMocks } = createDeps({
        findConfiguredModel: vi.fn<
          NonNullable<SessionHostDependencies["findConfiguredModel"]>
        >(() =>
          Promise.resolve(configuredModel(["text"], { reasoning: true }))
        ),
      });

      // The client can send any string; only a known tier reaches the runner.
      await host.enqueueInboxItem({
        sessionId: "s-bogus-tier",
        dedupeKey: "k-bogus",
        mode: "followup",
        turn: makeUserTurn(),
        model: MODEL_REF,
        modelEffort: "not-a-tier",
      });

      expect(runnerMocks.enqueue).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ effort: expect.anything() })
      );

      // A model that omits `reasoning` does not take an effort.
      const { host: defaultHost, runnerMocks: defaultRunner } = createDeps();

      await defaultHost.enqueueInboxItem({
        sessionId: "s-default-reasoning",
        dedupeKey: "k-default",
        mode: "followup",
        turn: makeUserTurn(),
        model: MODEL_REF,
        modelEffort: ModelEffort.Low,
      });

      expect(defaultRunner.enqueue).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ effort: expect.anything() })
      );
    });

    test("forwards the session's own project and keeps a detached session detached", async () => {
      const { host, runnerMocks, storeMocks } = createDeps();

      storeMocks.getSessionById.mockResolvedValueOnce({
        botId: "default",
        projectId: "proj-1",
        approvalPolicy: "edit",
        activeStreamId: null,
        allowRules: [],
        status: "idle",
      });
      await host.enqueueInboxItem({
        sessionId: "s-attached",
        dedupeKey: "k-attached",
        mode: "followup",
        turn: makeUserTurn(),
        model: MODEL_REF,
      });

      expect(runnerMocks.enqueue).toHaveBeenLastCalledWith(
        expect.objectContaining({ projectId: "proj-1" })
      );

      storeMocks.getSessionById.mockResolvedValueOnce({
        botId: "default",
        projectId: null,
        approvalPolicy: "edit",
        activeStreamId: null,
        allowRules: [],
        status: "idle",
      });
      await host.enqueueInboxItem({
        sessionId: "s-detached",
        dedupeKey: "k-detached",
        mode: "followup",
        turn: makeUserTurn(),
        model: MODEL_REF,
      });

      expect(runnerMocks.enqueue).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ projectId: expect.anything() })
      );
    });
  });

  describe("runner error translation", () => {
    test("gives each fork refusal its own code", async () => {
      const { host, runnerMocks } = createDeps();

      runnerMocks.fork.mockRejectedValueOnce(
        new AgentRunnerError("TURN_NOT_FORKABLE", {
          sessionId: "s-fork",
          turnId: "a1",
        })
      );
      await expect(host.forkSession("s-fork", "a1")).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError &&
          error.code === "TURN_NOT_FORKABLE" &&
          (error.data as { turnId?: string } | undefined)?.turnId === "a1"
      );

      runnerMocks.fork.mockRejectedValueOnce(
        new AgentRunnerError("FORK_WOULD_CUT_PENDING_WORK", {
          sessionId: "s-fork",
          turnId: "a1",
        })
      );
      await expect(host.forkSession("s-fork", "a1")).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError &&
          error.code === "FORK_WOULD_CUT_PENDING_WORK"
      );

      runnerMocks.fork.mockRejectedValueOnce(
        new AgentRunnerError("TURN_NOT_FOUND", {
          sessionId: "s-fork",
          turnId: "a9",
        })
      );
      await expect(host.forkSession("s-fork", "a9")).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError &&
          error.code === "TURN_NOT_FOUND" &&
          (error.data as { turnId?: string } | undefined)?.turnId === "a9"
      );
    });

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

    test("continueSession resolves optional model, delegates to runner, and translates errors", async () => {
      const { host, runnerMocks } = createDeps();

      const result = await host.continueSession({
        sessionId: "s-interrupted",
        model: MODEL_REF,
      });

      runnerMocks.continueInterrupted.mockRejectedValueOnce(
        new AgentRunnerError("SESSION_NOT_FOUND", { sessionId: "s-missing" })
      );
      await expect(
        host.continueSession({ sessionId: "s-missing" })
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError && error.code === "SESSION_NOT_FOUND"
      );

      expect(result).toStrictEqual({ accepted: true });
      expect(runnerMocks.continueInterrupted).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "s-interrupted",
          model: MODEL_REF,
        })
      );
    });

    test("maps an enqueue error while sending a new turn", async () => {
      const { host, runnerMocks } = createDeps();

      // Sending a new turn also enqueues; a soft-deleted row found at that point
      // must surface as the same transport error.
      runnerMocks.enqueue.mockRejectedValueOnce(
        new AgentRunnerError("SESSION_NOT_FOUND", { sessionId: "s-send-race" })
      );

      await expect(
        host.createSession({
          sessionId: "s-send-race",
          turns: [makeUserTurn()],
          model: MODEL_REF,
        })
      ).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError &&
          error.code === "SESSION_NOT_FOUND" &&
          (error.data as { sessionId?: string } | undefined)?.sessionId ===
            "s-send-race"
      );
    });
    test("removes the new side session when its first prompt cannot be queued", async () => {
      const { host, runnerMocks } = createDeps();
      runnerMocks.enqueue.mockRejectedValueOnce(
        new Error("the queue is closed")
      );

      await expect(
        host.createSideSession({
          hostSessionId: "host-1",
          prompt: { model: MODEL_REF, text: "a side question" },
        })
      ).rejects.toThrow("the queue is closed");

      // The request asked for a row and a prompt as one thing, so a refused
      // prompt must not leave an empty Side Session behind.
      expect(runnerMocks.delete).toHaveBeenCalledWith("side-1");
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

    test("deleteSessions refuses before any write when a later root is running", async () => {
      const { host, runnerMocks, storeMocks, sandboxMocks } = createDeps();
      storeMocks.getSessionById
        .mockResolvedValueOnce({
          botId: "default",
          projectId: null,
          approvalPolicy: "edit",
          activeStreamId: null,
          allowRules: [],
          status: "idle",
        })
        .mockResolvedValueOnce({
          botId: "default",
          projectId: null,
          approvalPolicy: "edit",
          activeStreamId: "run-2",
          allowRules: [],
          status: "running",
        });

      await expect(
        host.deleteSessions(["root-1", "root-2"])
      ).rejects.toMatchObject({ code: "SESSION_BUSY" });

      expect(runnerMocks.delete).not.toHaveBeenCalled();
      expect(sandboxMocks.release).not.toHaveBeenCalled();
    });

    test("deleteSessions refuses a busy Side Session before any write", async () => {
      const { host, runnerMocks, storeMocks } = createDeps();
      storeMocks.listSideSessions.mockResolvedValueOnce([
        { id: "side-1", status: "wait_review", activeStreamId: null },
      ]);

      await expect(host.deleteSessions(["root-1"])).rejects.toMatchObject({
        code: "SESSION_BUSY",
      });

      expect(runnerMocks.delete).not.toHaveBeenCalled();
    });

    test("deleteSessions refuses a live run whose session row looks idle", async () => {
      const { host, runnerMocks, sandboxMocks } = createDeps();
      runnerMocks.isSessionBusy.mockReturnValueOnce(true);

      await expect(host.deleteSessions(["root-1"])).rejects.toMatchObject({
        code: "SESSION_BUSY",
      });

      expect(runnerMocks.delete).not.toHaveBeenCalled();
      expect(sandboxMocks.release).not.toHaveBeenCalled();
    });

    test("deleteSessions deletes each root once and releases every removed subtree", async () => {
      const { host, runnerMocks, sandboxMocks } = createDeps();
      runnerMocks.delete
        .mockResolvedValueOnce({
          removed: true,
          sessionIds: ["root-1", "child-1"],
        })
        .mockResolvedValueOnce({
          removed: true,
          sessionIds: ["root-2"],
        });

      const result = await host.deleteSessions(["root-1", "child-1", "root-2"]);

      expect(result).toStrictEqual({
        removed: true,
        sessionIds: ["root-1", "child-1", "root-2"],
      });
      expect(runnerMocks.delete.mock.calls).toStrictEqual([
        ["root-1"],
        ["root-2"],
      ]);
      expect(sandboxMocks.release.mock.calls).toStrictEqual([
        ["root-1"],
        ["child-1"],
        ["root-2"],
      ]);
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

    test("records an approval policy change as a setting action", async () => {
      const { host, storeMocks } = createDeps();

      await host.setApprovalPolicy("s-policy", "readonly");

      expect(storeMocks.appendAction).toHaveBeenCalledWith({
        sessionId: "s-policy",
        action: {
          kind: "setting",
          key: "approvalPolicy",
          previous: "edit",
          next: "readonly",
        },
        at: expect.any(Number),
      });
    });

    test("records a stop that names a run, and nothing when no run is live", async () => {
      const { host, storeMocks } = createDeps();
      storeMocks.getSessionById.mockResolvedValueOnce({
        botId: "default",
        projectId: null,
        approvalPolicy: "edit",
        activeStreamId: "run-1",
        allowRules: [],
        status: "running",
      });

      await host.stopSession("s-stop");
      expect(storeMocks.appendAction).toHaveBeenCalledWith({
        sessionId: "s-stop",
        action: { kind: "stop", runId: "run-1" },
        at: expect.any(Number),
        runId: "run-1",
      });

      storeMocks.appendAction.mockClear();
      await host.stopSession("s-idle");
      expect(storeMocks.appendAction).not.toHaveBeenCalled();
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
      await server.client.setting.update({
        providers: [
          {
            id: MODEL_REF.providerId,
            name: "Test",
            protocol: "chat-completions",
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

      await server.runtime.store.saveSession({
        id: "route-live",
        title: "Live",
        metadata: {},
      });

      await expect(
        server.client.session.enqueueInboxItem({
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

      await server.client.session.deleteSession({ sessionId: "route-live" });

      await expect(
        server.client.session.enqueueInboxItem({
          sessionId: "route-live",
          dedupeKey: "txt-1",
          mode: "followup",
          turn: makeUserTurn(),
          model: MODEL_REF,
        })
      ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });

      await expect(
        server.client.session.updateSession({
          sessionId: "route-live",
          title: "Renamed after delete",
        })
      ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
    });

    test("enqueueInboxItem accepts a client projectId and does not forward it", async () => {
      const spy = vi
        .spyOn(server.runtime.sessionHost, "enqueueInboxItem")
        .mockResolvedValue({ item: fakeInboxItem("route-project") });

      try {
        await server.client.session.enqueueInboxItem({
          sessionId: "route-project",
          dedupeKey: "proj-wire",
          mode: "followup",
          turn: makeUserTurn(),
          model: MODEL_REF,
          projectId: "proj-from-client",
        });

        const forwarded = spy.mock.calls[0]?.[0];
        expect(forwarded).toBeDefined();
        // A session owns its project binding (ADR 0032). The field stays on
        // the wire for older clients, so the route must keep it away from the host.
        expect(forwarded).not.toHaveProperty("projectId");
      } finally {
        spy.mockRestore();
      }
    });
  });
});
