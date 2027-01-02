import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { DEFAULT_BOT_ID, LOCAL_COMPUTER_ID } from "@workspace/agent-client";
import type { AllowRule } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider } from "@workspace/agent/testing";
import { createFakeSandbox } from "@workspace/sandbox";
import type { AcquireSandboxInput, SandboxAdapter } from "@workspace/sandbox";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { normalizeProjectDir } from "../src/routers/project/project.schema";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const PROVIDER_ID = "test-provider";
const MODEL_ID = "test-model";
const MODEL_REF = { providerId: PROVIDER_ID, modelId: MODEL_ID };

const PROBE_DARWIN_OS = () =>
  Promise.resolve({
    os: "darwin" as const,
    arch: "arm64",
    shells: ["bash" as const],
    supportedIsolationTiers: ["direct" as const, "os" as const],
  });

const PROBE_DARWIN_DIRECT = () =>
  Promise.resolve({
    os: "darwin" as const,
    arch: "arm64",
    shells: ["bash" as const],
    supportedIsolationTiers: ["direct" as const],
  });

const PROBE_DARWIN_CONTAINER = () =>
  Promise.resolve({
    os: "darwin" as const,
    arch: "arm64",
    shells: ["bash" as const],
    supportedIsolationTiers: [
      "direct" as const,
      "os" as const,
      "container" as const,
    ],
  });

async function configureModel(
  server: TestServer,
  baseURL: string
): Promise<void> {
  await server.client.setting.update({
    providers: [
      {
        id: PROVIDER_ID,
        name: "Test Provider",
        protocol: "chat-completions",
        baseURL,
        apiKey: "test-key",
        active: true,
        models: [
          {
            id: MODEL_ID,
            name: "Test Model",
            active: true,
          },
        ],
      },
    ],
    defaultModel: MODEL_REF,
  });
}

function userTurn(id: string, text: string) {
  const now = Date.now();
  return {
    id,
    type: "user" as const,
    createdAt: now,
    status: "done" as const,
    content: [
      {
        id: `${id}-step`,
        type: "user" as const,
        createdAt: now,
        status: "done" as const,
        content: [{ type: "text" as const, text, createdAt: now }],
      },
    ],
  };
}

describe("Computer domain foundation (AIFY0-333)", () => {
  const servers: TestServer[] = [];
  const tempDirs: string[] = [];
  let fakeProvider: FakeProvider;

  beforeAll(async () => {
    fakeProvider = await startFakeProvider({
      scenario: {
        name: "computer-domain",
        rules: Array.from({ length: 16 }, () => ({ answer: "ok" })),
      },
    });
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  afterAll(async () => {
    await fakeProvider.close();
  });

  const startServer = async (
    options?: Parameters<typeof createTestServer>[1]
  ) => {
    const server = await createTestServer("computer-domain-", {
      probeLocalComputer: PROBE_DARWIN_OS,
      ...options,
    });
    servers.push(server);
    await server.runtime.start();
    return server;
  };

  test("auto-provisions built-in Local Computer at startup, reports capabilities, and blocks deletion", async () => {
    const server = await startServer();

    const { computers } = await server.client.computer.list();
    expect({
      count: computers.length,
      local: computers[0],
    }).toMatchObject({
      count: 1,
      local: {
        id: LOCAL_COMPUTER_ID,
        isLocal: true,
        transport: "local",
        status: "online",
        os: "darwin",
        arch: "arm64",
        shells: ["bash"],
        supportedIsolationTiers: ["direct", "os"],
        defaultIsolationTier: "direct",
      },
    });

    await expect(
      server.client.computer.delete({ computerId: LOCAL_COMPUTER_ID })
    ).rejects.toThrow("The built-in Local Computer cannot be deleted.");

    // Rejects setting an unsupported defaultIsolationTier fail-closed.
    await expect(
      server.client.computer.update({
        computerId: LOCAL_COMPUTER_ID,
        defaultIsolationTier: "container",
      })
    ).rejects.toThrow(
      "The requested Isolation Tier is not supported on this Computer."
    );

    const updated = await server.client.computer.update({
      computerId: LOCAL_COMPUTER_ID,
      name: "Work Mac",
      defaultIsolationTier: "os",
      envPatch: { HTTP_PROXY: "http://proxy.local:8080" },
    });
    expect({
      name: updated.computer.name,
      defaultIsolationTier: updated.computer.defaultIsolationTier,
      envKeys: updated.computer.envKeys,
    }).toStrictEqual({
      name: "Work Mac",
      defaultIsolationTier: "os",
      envKeys: ["HTTP_PROXY"],
    });
  });

  test("binds Projects to computerId with unique (computerId, primaryDir)", async () => {
    const server = await startServer();
    await server.runtime.computerRepo.insert({
      id: "comp-linux",
      name: "Linux Box",
      transport: "ws",
      status: "online",
      os: "linux",
      arch: "x64",
      shells: ["bash"],
      supportedIsolationTiers: ["direct", "os"],
      defaultIsolationTier: "direct",
    });

    const localProject = await server.client.project.create({
      name: "Local Repo",
      primaryDir: "/workspace/shared-path",
      additionalDirs: [],
    });

    // Same path on the SAME computer fails with PROJECT_DIR_EXISTS.
    await expect(
      server.client.project.create({
        name: "Duplicate Local Repo",
        primaryDir: "/workspace/shared-path",
        additionalDirs: [],
      })
    ).rejects.toThrow("A project already uses this directory.");

    // Same path on a DIFFERENT computer succeeds.
    const remoteProject = await server.client.project.create({
      name: "Linux Repo",
      computerId: "comp-linux",
      primaryDir: "/workspace/shared-path",
      additionalDirs: [],
    });

    // Cross-OS Windows path is accepted for a remote Windows computer.
    await server.runtime.computerRepo.insert({
      id: "comp-win",
      name: "Windows Workstation",
      transport: "ws",
      status: "online",
      os: "win32",
      arch: "x64",
      shells: ["powershell", "cmd"],
      supportedIsolationTiers: ["direct"],
      defaultIsolationTier: "direct",
    });
    const winProject = await server.client.project.create({
      name: "Win Repo",
      computerId: "comp-win",
      primaryDir: "C:\\Users\\dev\\repo",
      additionalDirs: [],
    });
    expect({
      localComputerId: localProject?.computerId,
      remoteComputerId: remoteProject?.computerId,
      winPrimaryDir: winProject?.primaryDir,
      winComputerId: winProject?.computerId,
    }).toStrictEqual({
      localComputerId: LOCAL_COMPUTER_ID,
      remoteComputerId: "comp-linux",
      winPrimaryDir: "C:\\Users\\dev\\repo",
      winComputerId: "comp-win",
    });
  });

  test("decouples Bot from Project and locks Session and Automation computerId via single resolution formula", async () => {
    const server = await startServer();
    await configureModel(server, fakeProvider.baseURL);

    await server.runtime.computerRepo.insert({
      id: "comp-linux",
      name: "Linux Box",
      transport: "ws",
      status: "online",
      os: "linux",
      arch: "x64",
      shells: ["bash"],
      supportedIsolationTiers: ["direct", "os"],
      defaultIsolationTier: "direct",
    });
    await server.runtime.computerRepo.insert({
      id: "comp-mac-2",
      name: "Studio Mac",
      transport: "ws",
      status: "online",
      os: "darwin",
      arch: "arm64",
      shells: ["bash"],
      supportedIsolationTiers: ["direct", "os"],
      defaultIsolationTier: "direct",
    });

    const { bot } = await server.client.bot.create({
      name: "Linux Specialist",
      defaultModel: MODEL_REF,
      sandbox: {
        defaultComputerId: "comp-linux",
        isolationTier: "os",
        isolateHome: false,
      },
    });
    expect({
      hasDefaultProjectId: "defaultProjectId" in bot,
      hasWorkspaceDirOverride: "workspaceDirOverride" in bot,
      defaultComputerId: bot.defaultComputerId,
      isolationTier: bot.sandbox.isolationTier,
    }).toStrictEqual({
      hasDefaultProjectId: false,
      hasWorkspaceDirOverride: false,
      defaultComputerId: "comp-linux",
      isolationTier: "os",
    });

    const project = await server.client.project.create({
      name: "Studio Project",
      computerId: "comp-mac-2",
      primaryDir: "/tmp/studio-project",
      additionalDirs: [],
    });

    await server.client.session.createSession({
      sessionId: "sess-project",
      botId: bot.id,
      projectId: project!.id,
      computerId: LOCAL_COMPUTER_ID,
      model: MODEL_REF,
      turns: [userTurn("t-1", "hi")],
    });
    await server.client.session.createSession({
      sessionId: "sess-explicit",
      botId: bot.id,
      computerId: LOCAL_COMPUTER_ID,
      model: MODEL_REF,
      turns: [userTurn("t-2", "hi")],
    });
    await server.client.session.createSession({
      sessionId: "sess-bot-default",
      botId: bot.id,
      model: MODEL_REF,
      turns: [userTurn("t-3", "hi")],
    });
    await server.client.session.createSession({
      sessionId: "sess-local-fallback",
      botId: DEFAULT_BOT_ID,
      model: MODEL_REF,
      turns: [userTurn("t-4", "hi")],
    });

    const autoProject = await server.client.automation.create({
      botId: bot.id,
      projectId: project!.id,
      prompt: "Check repo",
      recurrence: { type: "interval", everySeconds: 3600 },
    });
    const firedProject = await server.runtime.automationStore.runNow(
      autoProject.automation.id
    );

    const autoBotDefault = await server.client.automation.create({
      botId: bot.id,
      prompt: "Run maintenance",
      recurrence: { type: "interval", everySeconds: 3600 },
    });
    const firedBotDefault = await server.runtime.automationStore.runNow(
      autoBotDefault.automation.id
    );

    const [
      projectSession,
      explicitSession,
      botDefaultSession,
      localFallbackSession,
      autoProjectSession,
      autoBotSession,
    ] = await Promise.all([
      server.runtime.store.getSessionById("sess-project"),
      server.runtime.store.getSessionById("sess-explicit"),
      server.runtime.store.getSessionById("sess-bot-default"),
      server.runtime.store.getSessionById("sess-local-fallback"),
      server.runtime.store.getSessionById(firedProject.sessionId!),
      server.runtime.store.getSessionById(firedBotDefault.sessionId!),
    ]);

    expect({
      projectSession: projectSession?.computerId,
      explicitSession: explicitSession?.computerId,
      botDefaultSession: botDefaultSession?.computerId,
      localFallbackSession: localFallbackSession?.computerId,
      autoProjectSession: autoProjectSession?.computerId,
      autoBotSession: autoBotSession?.computerId,
    }).toStrictEqual({
      projectSession: "comp-mac-2",
      explicitSession: LOCAL_COMPUTER_ID,
      botDefaultSession: "comp-linux",
      localFallbackSession: LOCAL_COMPUTER_ID,
      autoProjectSession: "comp-mac-2",
      autoBotSession: "comp-linux",
    });
  });

  test("layers Computer.env beneath Bot.env and binds Bot-scoped command/path Allow Rules to computerId", async () => {
    const server = await startServer({
      probeLocalComputer: PROBE_DARWIN_DIRECT,
    });
    await configureModel(server, fakeProvider.baseURL);

    await server.client.computer.update({
      computerId: LOCAL_COMPUTER_ID,
      envPatch: {
        SHARED_VAR: "from-computer",
        COMPUTER_ONLY: "yes",
      },
    });

    const botRuleLocal: AllowRule = {
      kind: "command",
      tool: "bash",
      command: "echo hi",
      cwd: "/tmp",
      computerId: LOCAL_COMPUTER_ID,
    };
    const botRuleRemote: AllowRule = {
      kind: "command",
      tool: "bash",
      command: "echo hi",
      cwd: "/tmp",
      computerId: "comp-other",
    };

    const { bot } = await server.client.bot.create({
      name: "Layered Env Bot",
      defaultModel: MODEL_REF,
      env: {
        SHARED_VAR: "from-bot",
        BOT_ONLY: "yes",
      },
      allowRules: [botRuleLocal, botRuleRemote],
    });

    await server.runtime.store.saveSession({
      id: "sess-env-check",
      title: "Env check",
      botId: bot.id,
      computerId: LOCAL_COMPUTER_ID,
    });

    const host = await server.runtime.resolveSessionHost({
      sessionId: "sess-env-check",
      botId: bot.id,
      model: MODEL_REF,
    });

    const output: string[] = [];
    const result = await host.sandbox.exec(
      'printf "%s|%s|%s" "$SHARED_VAR" "$COMPUTER_ONLY" "$BOT_ONLY"',
      {
        onData: (channel, chunk) => {
          if (channel === "stdout") {
            output.push(chunk.toString());
          }
        },
      }
    );

    expect({
      allowRuleCount: bot.allowRules.length,
      computerId: host.computerId,
      exitCode: result.exitCode,
      output: output.join(""),
    }).toStrictEqual({
      allowRuleCount: 2,
      computerId: LOCAL_COMPUTER_ID,
      exitCode: 0,
      output: "from-bot|yes|yes",
    });
  });

  test("persists container Physical Id across server restart and releases it on Delete Session", async () => {
    const sharedDir = mkdtempSync(path.join(tmpdir(), "computer-restart-"));
    tempDirs.push(sharedDir);

    const seenAcquireInputs: AcquireSandboxInput[] = [];
    const disposedPhysicalIds: string[] = [];
    const containerFactory = (): SandboxAdapter => ({
      name: "fake-container",
      acquire(acquireInput) {
        seenAcquireInputs.push(acquireInput);
        const physicalId = acquireInput.physicalId ?? `ctr-${acquireInput.id}`;
        return Promise.resolve({
          physicalId,
          sandbox: createFakeSandbox({ cwd: acquireInput.projectDirs[0] }),
          dispose: () => {
            disposedPhysicalIds.push(physicalId);
            return Promise.resolve();
          },
        });
      },
      disposePhysical(physicalId) {
        disposedPhysicalIds.push(physicalId);
        return Promise.resolve();
      },
    });

    // Boot 1: acquire container sandbox and persist physicalId.
    const server1 = await createTestServer("computer-restart-1-", {
      dir: sharedDir,
      probeLocalComputer: PROBE_DARWIN_CONTAINER,
      sandboxAdapterFactories: { container: () => containerFactory() },
    });
    await server1.runtime.start();
    await configureModel(server1, fakeProvider.baseURL);
    const { bot } = await server1.client.bot.create({
      name: "Container Bot",
      defaultModel: MODEL_REF,
      sandbox: {
        defaultComputerId: null,
        isolationTier: "container",
        image: "node:22",
        isolateHome: false,
      },
    });
    await server1.runtime.store.saveSession({
      id: "sess-container",
      title: "Container run",
      botId: bot.id,
      computerId: LOCAL_COMPUTER_ID,
    });
    await server1.runtime.resolveSessionHost({
      sessionId: "sess-container",
      botId: bot.id,
      model: MODEL_REF,
    });
    const persistedBeforeRestart =
      await server1.runtime.sandboxHandleStore.get("sess-container");
    await server1.close();

    expect({
      firstAcquirePhysicalId: seenAcquireInputs[0]?.physicalId,
      persistedPhysicalId: persistedBeforeRestart?.physicalId,
      disposedOnRestart: [...disposedPhysicalIds],
    }).toStrictEqual({
      firstAcquirePhysicalId: undefined,
      persistedPhysicalId: "ctr-sess-container",
      disposedOnRestart: [],
    });

    // Boot 2: restart reattaches to persisted physicalId, then Delete Session releases it.
    const server2 = await createTestServer("computer-restart-2-", {
      dir: sharedDir,
      probeLocalComputer: PROBE_DARWIN_CONTAINER,
      sandboxAdapterFactories: { container: () => containerFactory() },
    });
    servers.push(server2);
    await server2.runtime.start();
    await server2.runtime.resolveSessionHost({
      sessionId: "sess-container",
      botId: bot.id,
      model: MODEL_REF,
    });

    await server2.client.session.deleteSession({ sessionId: "sess-container" });

    expect({
      reattachedPhysicalId: seenAcquireInputs[1]?.physicalId,
      disposedAfterDelete: disposedPhysicalIds,
      persistedAfterDelete:
        await server2.runtime.sandboxHandleStore.get("sess-container"),
    }).toStrictEqual({
      reattachedPhysicalId: "ctr-sess-container",
      disposedAfterDelete: ["ctr-sess-container"],
      persistedAfterDelete: null,
    });
  });

  test("fails closed when resolving a run on an offline, version_mismatch, or unbacked remote Computer", async () => {
    const server = await startServer();
    await configureModel(server, fakeProvider.baseURL);

    await server.runtime.computerRepo.insert({
      id: "comp-offline",
      name: "Offline Box",
      transport: "ws",
      status: "offline",
      os: "linux",
      arch: "x64",
      shells: ["bash"],
      supportedIsolationTiers: ["direct"],
      defaultIsolationTier: "direct",
    });
    await server.runtime.computerRepo.insert({
      id: "comp-mismatch",
      name: "Old Worker",
      transport: "ws",
      status: "version_mismatch",
      os: "linux",
      arch: "x64",
      shells: ["bash"],
      supportedIsolationTiers: ["direct"],
      defaultIsolationTier: "direct",
    });
    await server.runtime.computerRepo.insert({
      id: "comp-online-remote",
      name: "Remote Box",
      transport: "ws",
      status: "online",
      os: "linux",
      arch: "x64",
      shells: ["bash"],
      supportedIsolationTiers: ["direct"],
      defaultIsolationTier: "direct",
    });

    await server.runtime.store.saveSession({
      id: "sess-offline",
      title: "Offline",
      botId: DEFAULT_BOT_ID,
      computerId: "comp-offline",
    });
    await server.runtime.store.saveSession({
      id: "sess-mismatch",
      title: "Mismatch",
      botId: DEFAULT_BOT_ID,
      computerId: "comp-mismatch",
    });
    await server.runtime.store.saveSession({
      id: "sess-online-remote",
      title: "Online remote",
      botId: DEFAULT_BOT_ID,
      computerId: "comp-online-remote",
    });

    await expect(
      server.runtime.resolveSessionHost({
        sessionId: "sess-offline",
        botId: DEFAULT_BOT_ID,
        model: MODEL_REF,
      })
    ).rejects.toMatchObject({
      code: "COMPUTER_UNAVAILABLE",
    });

    await expect(
      server.runtime.resolveSessionHost({
        sessionId: "sess-mismatch",
        botId: DEFAULT_BOT_ID,
        model: MODEL_REF,
      })
    ).rejects.toMatchObject({
      code: "COMPUTER_UNAVAILABLE",
    });

    await expect(
      server.runtime.resolveSessionHost({
        sessionId: "sess-online-remote",
        botId: DEFAULT_BOT_ID,
        model: MODEL_REF,
      })
    ).rejects.toMatchObject({
      code: "COMPUTER_UNAVAILABLE",
      message:
        'Remote computer "comp-online-remote" has no active Worker transport.',
    });
  });

  test("normalizes POSIX and Windows project paths independently of host OS", () => {
    expect({
      posixTrailing: normalizeProjectDir("/workspace/repo/"),
      posixDotDot: normalizeProjectDir("/workspace/a/../repo//"),
      posixRoot: normalizeProjectDir("/"),
      winBackslash: normalizeProjectDir("C:\\Users\\dev\\repo\\"),
      winMixedSlashes: normalizeProjectDir("C:/Users/dev/../alice/repo/"),
      winRoot: normalizeProjectDir("C:\\"),
    }).toStrictEqual({
      posixTrailing: "/workspace/repo",
      posixDotDot: "/workspace/repo",
      posixRoot: "/",
      winBackslash: "C:\\Users\\dev\\repo",
      winMixedSlashes: "C:\\Users\\alice\\repo",
      winRoot: "C:\\",
    });
  });

  test("deduplicates Bot-scoped allow_rule rows by computer-prefixed rule_key", async () => {
    const server = await startServer();
    const rule: AllowRule = {
      kind: "command",
      tool: "bash",
      command: "ls -la",
      cwd: "/tmp",
      computerId: LOCAL_COMPUTER_ID,
    };

    await server.runtime.allowRuleRepo.addForScope("bot", DEFAULT_BOT_ID, rule);
    await server.runtime.allowRuleRepo.addForScope("bot", DEFAULT_BOT_ID, rule);
    const rules = await server.runtime.allowRuleRepo.listForScope(
      "bot",
      DEFAULT_BOT_ID
    );

    expect(rules).toStrictEqual([rule]);
  });
});
