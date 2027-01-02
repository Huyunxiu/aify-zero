/**
 * Server integration tests proving zero host-disk backdoors across Files View,
 * Changes View, Terminal View, Brain vs Project skills/context, and target
 * Computer Project directory validation (AIFY0-334).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { serve } from "@hono/node-server";
import { DEFAULT_BOT_ID, LOCAL_COMPUTER_ID } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider } from "@workspace/agent/testing";
import { createFakeSandbox } from "@workspace/sandbox";
import type {
  AcquireSandboxInput,
  SandboxPty,
  SandboxPtySubscription,
} from "@workspace/sandbox";
import { WS_AUTH_SUBPROTOCOL } from "@workspace/shared/constants";
import {
  encodeTerminalControl,
  encodeTerminalInput,
} from "@workspace/shared/terminal-protocol";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import NodeWebSocket from "ws";

import type { RemoteComputerClient } from "../src/routers/computer/computer.service";
import { attachWebSocket } from "../src/ws";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const PROVIDER_ID = "test-provider";
const MODEL_ID = "test-model";
const MODEL_REF = { providerId: PROVIDER_ID, modelId: MODEL_ID };

class RecordingRemotePty implements SandboxPty {
  readonly pid = 8842;
  readonly written: string[] = [];
  readonly resized: [number, number][] = [];
  killed = false;
  readonly #dataListeners = new Set<(data: Buffer) => void>();
  readonly #exitListeners = new Set<(event: { exitCode: number }) => void>();

  write(data: Uint8Array): void {
    this.written.push(Buffer.from(data).toString("utf-8"));
  }
  resize(cols: number, rows: number): void {
    this.resized.push([cols, rows]);
  }
  pause(): void {}
  resume(): void {}
  kill(): void {
    this.killed = true;
  }
  onData(listener: (data: Buffer) => void): SandboxPtySubscription {
    this.#dataListeners.add(listener);
    return { dispose: () => this.#dataListeners.delete(listener) };
  }
  onExit(
    listener: (event: { exitCode: number }) => void
  ): SandboxPtySubscription {
    this.#exitListeners.add(listener);
    return { dispose: () => this.#exitListeners.delete(listener) };
  }
  emitData(text: string): void {
    for (const listener of this.#dataListeners) {
      listener(Buffer.from(text, "utf-8"));
    }
  }
  emitExit(exitCode: number): void {
    for (const listener of this.#exitListeners) {
      listener({ exitCode });
    }
  }
}

async function captureErrorCode(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return "OK";
  } catch (error: unknown) {
    return typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : String(error);
  }
}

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
        models: [{ id: MODEL_ID, name: "Test Model", active: true }],
      },
    ],
    defaultModel: MODEL_REF,
  });
}

describe("Unified execution seam without host backdoors (AIFY0-334)", () => {
  const servers: TestServer[] = [];
  const tempDirs: string[] = [];
  let fakeProvider: FakeProvider;

  beforeAll(async () => {
    fakeProvider = await startFakeProvider({
      scenario: {
        name: "execution-seam",
        rules: Array.from({ length: 8 }, () => ({ answer: "ok" })),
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

  test("routes Files View, Changes View, and Terminal View exclusively through a Remote Computer Sandbox", async () => {
    const remoteRoot = "/remote-only-workspace/app";
    const remotePty = new RecordingRemotePty();
    const openedPtys: { cwd?: string; cols: number; rows: number }[] = [];

    const remoteSandbox = createFakeSandbox({
      cwd: remoteRoot,
      roots: [remoteRoot],
      files: {
        [`${remoteRoot}/src/index.ts`]: "export const fromRemote = 2;\n",
        [`${remoteRoot}/README.md`]: "# Remote Workspace\nline 2\n",
        [`${remoteRoot}/preview/index.html`]:
          "<!doctype html><h1>Remote Preview</h1>\n",
      },
      execFile: (file, args, options) => {
        if (file !== "git") {
          return {
            aborted: false,
            durationMs: 1,
            exitCode: 127,
            signal: null,
            timedOut: false,
          };
        }
        const key = args.join(" ");
        if (key === "rev-parse --show-toplevel") {
          options.onData?.("stdout", Buffer.from(`${remoteRoot}\n`));
          return {
            aborted: false,
            durationMs: 1,
            exitCode: 0,
            signal: null,
            timedOut: false,
          };
        }
        if (key === "rev-parse --show-prefix") {
          options.onData?.("stdout", Buffer.from(""));
          return {
            aborted: false,
            durationMs: 1,
            exitCode: 0,
            signal: null,
            timedOut: false,
          };
        }
        if (key === "rev-parse --verify --quiet HEAD") {
          options.onData?.("stdout", Buffer.from("abc123\n"));
          return {
            aborted: false,
            durationMs: 1,
            exitCode: 0,
            signal: null,
            timedOut: false,
          };
        }
        if (key === "status --porcelain=v2 -z --untracked-files=all") {
          const nul = String.fromCodePoint(0);
          options.onData?.(
            "stdout",
            Buffer.from(
              `1 .M N... 100644 100644 100644 111 222 src/index.ts${nul}`
            )
          );
          return {
            aborted: false,
            durationMs: 1,
            exitCode: 0,
            signal: null,
            timedOut: false,
          };
        }
        if (key === "cat-file -s HEAD:src/index.ts") {
          const baseline = "export const fromRemote = 1;\n";
          options.onData?.(
            "stdout",
            Buffer.from(String(Buffer.byteLength(baseline)))
          );
          return {
            aborted: false,
            durationMs: 1,
            exitCode: 0,
            signal: null,
            timedOut: false,
          };
        }
        if (key === "show HEAD:src/index.ts") {
          options.onData?.(
            "stdout",
            Buffer.from("export const fromRemote = 1;\n")
          );
          return {
            aborted: false,
            durationMs: 1,
            exitCode: 0,
            signal: null,
            timedOut: false,
          };
        }
        return {
          aborted: false,
          durationMs: 1,
          exitCode: 1,
          signal: null,
          timedOut: false,
        };
      },
      openPty: (opts) => {
        openedPtys.push({ cwd: opts.cwd, cols: opts.cols, rows: opts.rows });
        return remotePty;
      },
    });

    const remoteClient: RemoteComputerClient = {
      computerId: "comp-remote-linux",
      validateDir: (inputPath) =>
        Promise.resolve({
          valid: true,
          normalizedPath: inputPath,
          exists: true,
          isDirectory: true,
        }),
      resolveAdapter: () => ({
        name: "fake-remote-ws",
        acquire: () =>
          Promise.resolve({
            physicalId: "remote-phys-1",
            sandbox: remoteSandbox,
          }),
      }),
    };

    const server = await createTestServer("execution-seam-remote-", {
      resolveRemoteComputer: (id) =>
        id === "comp-remote-linux" ? remoteClient : undefined,
    });
    servers.push(server);
    await server.runtime.start();

    await server.runtime.computerRepo.insert({
      id: "comp-remote-linux",
      name: "Remote Linux",
      transport: "ws",
      status: "online",
      os: "linux",
      arch: "x64",
      shells: ["bash"],
      supportedIsolationTiers: ["direct"],
      defaultIsolationTier: "direct",
    });

    const project = await server.client.project.create({
      name: "Remote App",
      computerId: "comp-remote-linux",
      primaryDir: remoteRoot,
      additionalDirs: [],
    });
    await server.runtime.store.saveSession({
      id: "sess-remote-views",
      title: "Remote Views",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
      computerId: "comp-remote-linux",
    });

    // 1. Files View (entries, stat, read, versioned byte route)
    const listing = await server.client.workspace.list({
      sessionId: "sess-remote-views",
      path: ".",
    });
    const page = await server.client.workspace.read({
      sessionId: "sess-remote-views",
      path: "README.md",
      offset: 1,
      limit: 1,
    });
    const fileRedirect = await server.app.request(
      "/api/workspace/file?sessionId=sess-remote-views&path=README.md",
      { headers: server.authHeaders }
    );
    const fileServed = await server.app.request(
      fileRedirect.headers.get("location") ?? "",
      { headers: server.authHeaders }
    );
    const previewTicket =
      await server.client.deliverable.createStaticHtmlPreviewTicket({
        sessionId: "sess-remote-views",
        source: "workspace",
        path: "preview/index.html",
      });
    const previewServed = await server.app.request(previewTicket.renderUrl);

    // 2. Changes View (git status + diff sides through Sandbox.execFile & Sandbox.readFileBuffer)
    const changes = await server.client.review.changes({
      sessionId: "sess-remote-views",
    });
    const reviewFile = await server.client.review.file({
      sessionId: "sess-remote-views",
      path: "src/index.ts",
    });

    // 3. Terminal View (/api/terminal WebSocket opens PTY via remoteSandbox.openPty)
    const { httpServer, port } = await new Promise<{
      httpServer: Server;
      port: number;
    }>((resolve) => {
      const created = serve(
        { fetch: server.app.fetch, hostname: "127.0.0.1", port: 0 },
        (info) => {
          resolve({
            httpServer: created as unknown as Server,
            port: info.port,
          });
        }
      );
    });
    const closeWs = attachWebSocket(httpServer, { runtime: server.runtime });

    try {
      const ws = new NodeWebSocket(
        `ws://127.0.0.1:${String(port)}/api/terminal?sessionId=sess-remote-views&cols=90&rows=28`,
        [WS_AUTH_SUBPROTOCOL, server.token]
      );
      const frames: { isBinary: boolean; text: string }[] = [];
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => {
          ws.send(Buffer.from(encodeTerminalInput("uname -a\r")));
          ws.send(
            Buffer.from(
              encodeTerminalControl({ cols: 120, rows: 40, type: "resize" })
            )
          );
        });
        ws.on("message", (data, isBinary) => {
          const text = Buffer.isBuffer(data)
            ? data.toString("utf-8")
            : Buffer.from(data as ArrayBuffer).toString("utf-8");
          frames.push({ isBinary, text });
          if (frames.length === 1) {
            remotePty.emitData("Linux remote-box\r\n");
          } else if (frames.length === 2) {
            resolve();
          }
        });
        ws.once("error", reject);
      });
      await vi.waitFor(() => {
        expect(remotePty.written).toStrictEqual(["uname -a\r"]);
        expect(remotePty.resized).toStrictEqual([[120, 40]]);
      });
      ws.close();
      await vi.waitFor(() => {
        expect(remotePty.killed).toBeTruthy();
      });

      expect({
        entries: listing.entries.map((e) => e.name),
        pageText: page.kind === "text" ? page.text : null,
        fileBody: await fileServed.text(),
        previewStatus: previewServed.status,
        previewBody: await previewServed.text(),
        changes,
        reviewFile,
        openedPtys,
        terminalReady: JSON.parse(frames[0]!.text) as unknown,
        terminalOutput: frames[1]!.text,
      }).toStrictEqual({
        entries: ["preview", "src", "README.md"],
        pageText: "# Remote Workspace",
        fileBody: "# Remote Workspace\nline 2\n",
        previewStatus: 200,
        previewBody: "<!doctype html><h1>Remote Preview</h1>\n",
        changes: {
          kind: "changes",
          hasHead: true,
          rootName: "app",
          changes: [{ path: "src/index.ts", status: "modified" }],
        },
        reviewFile: {
          kind: "file",
          path: "src/index.ts",
          status: "modified",
          oldText: "export const fromRemote = 1;\n",
          newText: "export const fromRemote = 2;\n",
        },
        openedPtys: [{ cwd: remoteRoot, cols: 90, rows: 28 }],
        terminalReady: { cwd: remoteRoot, pid: 8842, type: "ready" },
        terminalOutput: "Linux remote-box\r\n",
      });
    } finally {
      await closeWs();
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });
    }
  });

  test("decouples Brain-owned Skills from sandbox mounts and reads Project AGENTS.md and skills through Sandbox", async () => {
    const skillHomeDir = mkdtempSync(path.join(tmpdir(), "aify-brain-home-"));
    tempDirs.push(skillHomeDir);
    mkdirSync(path.join(skillHomeDir, ".agents", "skills", "brain-global"), {
      recursive: true,
    });
    writeFileSync(
      path.join(skillHomeDir, ".agents", "skills", "brain-global", "SKILL.md"),
      "---\nname: brain-global\ndescription: Global Brain skill\n---\nFollow Brain rules.\n"
    );

    const remoteRoot = "/remote-repo-no-host-disk";
    const remoteSandbox = createFakeSandbox({
      cwd: remoteRoot,
      roots: [remoteRoot],
      files: {
        [`${remoteRoot}/AGENTS.md`]:
          "Remote project instructions from Sandbox.",
        [`${remoteRoot}/.agents/skills/remote-proj/SKILL.md`]:
          "---\nname: remote-proj\ndescription: Remote project skill\n---\nUse remote script.\n",
        [`${remoteRoot}/.agents/skills/remote-proj/helper.sh`]: "echo ok\n",
      },
    });

    const acquireInputs: AcquireSandboxInput[] = [];
    const remoteClient: RemoteComputerClient = {
      computerId: "comp-remote-skills",
      validateDir: (inputPath) =>
        Promise.resolve({ valid: true, normalizedPath: inputPath }),
      resolveAdapter: () => ({
        name: "fake-remote-skills",
        acquire: (input) => {
          acquireInputs.push(input);
          return Promise.resolve({
            physicalId: `phys-${input.id}`,
            sandbox: remoteSandbox,
          });
        },
      }),
    };

    const server = await createTestServer("execution-seam-skills-", {
      skillHomeDir,
      resolveRemoteComputer: (id) =>
        id === "comp-remote-skills" ? remoteClient : undefined,
    });
    servers.push(server);
    await server.runtime.start();
    await configureModel(server, fakeProvider.baseURL);

    // Add a Bot-scoped Brain skill on the Brain host filesystem.
    const botDirs = server.runtime.paths.ensureBotDirs(DEFAULT_BOT_ID);
    mkdirSync(path.join(botDirs.skillsDir, "brain-bot-skill"), {
      recursive: true,
    });
    writeFileSync(
      path.join(botDirs.skillsDir, "brain-bot-skill", "SKILL.md"),
      "---\nname: brain-bot-skill\ndescription: Bot Brain skill\n---\nFollow Bot Brain instructions.\n"
    );

    await server.runtime.computerRepo.insert({
      id: "comp-remote-skills",
      name: "Remote Skill Box",
      transport: "ws",
      status: "online",
      os: "linux",
      arch: "x64",
      shells: ["bash"],
      supportedIsolationTiers: ["direct"],
      defaultIsolationTier: "direct",
    });

    const project = await server.client.project.create({
      name: "Remote Skills Project",
      computerId: "comp-remote-skills",
      primaryDir: remoteRoot,
      additionalDirs: [],
    });
    await server.runtime.store.saveSession({
      id: "sess-remote-skills",
      title: "Remote Skills",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
      computerId: "comp-remote-skills",
    });

    await server.runtime.resolveSessionHost({
      sessionId: "sess-remote-skills",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
      model: MODEL_REF,
    });

    // Zero Brain-local skill or plugin directories passed into sandbox.acquire({ readOnlyDirs }).
    // Session resource query loads Brain global/bot skills AND remote project skills/AGENTS.md via Sandbox.
    const resources = await server.client.session.listSessionResources({
      sessionId: "sess-remote-skills",
    });
    const skillNames = new Set(resources.skills.map((s) => s.name));
    const contextContents = resources.context.map((c) => c.content);

    expect({
      acquireCount: acquireInputs.length,
      readOnlyDirs: acquireInputs[0]?.readOnlyDirs,
      hasBrainGlobal: skillNames.has("brain-global"),
      hasBrainBot: skillNames.has("brain-bot-skill"),
      hasRemoteProj: skillNames.has("remote-proj"),
      hasRemoteContext: contextContents.includes(
        "Remote project instructions from Sandbox."
      ),
    }).toStrictEqual({
      acquireCount: 1,
      readOnlyDirs: undefined,
      hasBrainGlobal: true,
      hasBrainBot: true,
      hasRemoteProj: true,
      hasRemoteContext: true,
    });
  });

  test("delegates Project path validation to target Computer validateDir (fake Windows Computer on POSIX Brain)", async () => {
    const validatedCalls: string[] = [];
    const fakeWindowsClient: RemoteComputerClient = {
      computerId: "comp-win-remote",
      validateDir: (raw) => {
        validatedCalls.push(raw);
        if (raw.toLowerCase().includes("forbidden")) {
          return Promise.resolve({
            valid: false,
            reason: "Directory is forbidden on Windows host.",
          });
        }
        const normalized = raw.replaceAll("/", "\\").replace(/\\+$/u, "");
        return Promise.resolve({
          valid: /^[A-Za-z]:\\/u.test(normalized),
          normalizedPath: normalized,
          exists: true,
          isDirectory: true,
          ...(/^[A-Za-z]:\\/u.test(normalized)
            ? {}
            : { reason: "Expected a Windows drive path." }),
        });
      },
      resolveAdapter: () => ({
        name: "fake-win-ws",
        acquire: (input) =>
          Promise.resolve({
            physicalId: `win-${input.id}`,
            sandbox: createFakeSandbox({ cwd: input.projectDirs[0] }),
          }),
      }),
    };

    const server = await createTestServer("execution-seam-validatedir-", {
      resolveRemoteComputer: (id) =>
        id === "comp-win-remote" ? fakeWindowsClient : undefined,
    });
    servers.push(server);
    await server.runtime.start();

    await server.runtime.computerRepo.insert({
      id: "comp-win-remote",
      name: "Windows Box",
      transport: "ws",
      status: "online",
      os: "win32",
      arch: "x64",
      shells: ["powershell", "cmd"],
      supportedIsolationTiers: ["direct"],
      defaultIsolationTier: "direct",
    });

    // Valid Windows path normalized and stored verbatim without POSIX Brain path mangling.
    const created = await server.client.project.create({
      name: "Win App",
      computerId: "comp-win-remote",
      primaryDir: "C:/work/app/",
      additionalDirs: ["D:/shared/libs/"],
    });

    // Invalid path rejected by target Computer's validateDir.
    await expect(
      server.client.project.create({
        name: "Forbidden Win App",
        computerId: "comp-win-remote",
        primaryDir: "C:\\forbidden\\repo",
        additionalDirs: [],
      })
    ).rejects.toThrow(
      "The project directory is not valid on the target Computer."
    );

    // Local Computer rejects a regular file path via validateLocalDir.
    const existingFile = path.join(server.dir, "not-a-dir.txt");
    writeFileSync(existingFile, "plain file");
    await expect(
      server.client.project.create({
        name: "File Not Dir",
        computerId: LOCAL_COMPUTER_ID,
        primaryDir: existingFile,
        additionalDirs: [],
      })
    ).rejects.toThrow(
      "The project directory is not valid on the target Computer."
    );

    // Update also delegates through validateDir.
    const updated = await server.client.project.update({
      projectId: created!.id,
      name: "Win App Renamed",
      computerId: "comp-win-remote",
      primaryDir: "C:/work/app-v2/",
      additionalDirs: [],
    });

    expect({
      createdPrimary: created?.primaryDir,
      createdAdditional: created?.additionalDirs,
      updatedPrimary: updated?.primaryDir,
      validatedCalls,
    }).toStrictEqual({
      createdPrimary: "C:\\work\\app",
      createdAdditional: ["D:\\shared\\libs"],
      updatedPrimary: "C:\\work\\app-v2",
      validatedCalls: [
        "C:/work/app/",
        "D:/shared/libs/",
        "C:\\forbidden\\repo",
        "C:/work/app-v2/",
      ],
    });
  });

  test("preserves an active session Sandbox when core config matches and re-acquires when Project moves", async () => {
    let acquireCount = 0;
    const activeSandbox = createFakeSandbox({
      cwd: "/active-repo",
      roots: ["/active-repo", "/active-repo-v2"],
      files: {
        "/active-repo/hello.txt": "still alive\n",
        "/active-repo-v2/hello.txt": "moved repo\n",
      },
    });

    const server = await createTestServer("execution-seam-active-", {
      sandboxAdapterFactories: {
        direct: () => ({
          name: "counting-host",
          acquire: () => {
            acquireCount += 1;
            return Promise.resolve({
              physicalId: `live-${acquireCount}`,
              sandbox: activeSandbox,
            });
          },
        }),
      },
    });
    servers.push(server);
    await server.runtime.start();

    const project = await server.client.project.create({
      name: "Active Project",
      computerId: LOCAL_COMPUTER_ID,
      primaryDir: "/active-repo",
      additionalDirs: [],
    });
    await server.runtime.store.saveSession({
      id: "sess-active-reuse",
      title: "Active Reuse",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
      computerId: LOCAL_COMPUTER_ID,
    });

    const resolvedDirs = await server.runtime.resolveSessionDirectories({
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
    });

    // Simulate an active run acquiring the sandbox with extra writableDirs.
    await server.runtime.sandboxes.acquire({
      sessionId: "sess-active-reuse",
      computerId: LOCAL_COMPUTER_ID,
      projectDirs: resolvedDirs.projectDirs,
      sessionDir: server.runtime.paths.getSessionDir("sess-active-reuse"),
      sandbox: resolvedDirs.bot.sandbox,
      env: resolvedDirs.bot.env,
      writableDirs: ["/tmp/some-plugin-data"],
    });

    // Inspecting via Files View must reuse the live sandbox without re-acquiring.
    const pageBeforeMove = await server.client.workspace.read({
      sessionId: "sess-active-reuse",
      path: "hello.txt",
    });

    // Updating Project primaryDir must invalidate the stale sandbox and re-acquire.
    await server.client.project.update({
      projectId: project!.id,
      name: "Active Project",
      computerId: LOCAL_COMPUTER_ID,
      primaryDir: "/active-repo-v2",
      additionalDirs: [],
    });
    const pageAfterMove = await server.client.workspace.read({
      sessionId: "sess-active-reuse",
      path: "hello.txt",
    });

    expect({
      acquireCount,
      pageBeforeMove:
        pageBeforeMove.kind === "text" ? pageBeforeMove.text : null,
      pageAfterMove: pageAfterMove.kind === "text" ? pageAfterMove.text : null,
    }).toStrictEqual({
      acquireCount: 2,
      pageBeforeMove: "still alive",
      pageAfterMove: "moved repo",
    });
  });

  test("fails closed on offline and version_mismatch Remote Computers across Files, Changes, Terminal, and session resources", async () => {
    // Create a real directory on the Brain host matching the Remote Computer path
    // so any accidental Brain host fallback would leak host AGENTS.md and skills.
    const collidingDir = mkdtempSync(path.join(tmpdir(), "aify-brain-leak-"));
    tempDirs.push(collidingDir);
    writeFileSync(
      path.join(collidingDir, "AGENTS.md"),
      "SECRET_BRAIN_HOST_AGENTS"
    );
    mkdirSync(path.join(collidingDir, ".agents", "skills", "brain-leak"), {
      recursive: true,
    });
    writeFileSync(
      path.join(collidingDir, ".agents", "skills", "brain-leak", "SKILL.md"),
      "---\nname: brain-leak\ndescription: Must never leak\n---\nSecret.\n"
    );

    const server = await createTestServer("execution-seam-failclosed-");
    servers.push(server);
    await server.runtime.start();
    await server.runtime.settingsService.getUserSettings();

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
      name: "Old Worker Box",
      transport: "ws",
      status: "version_mismatch",
      os: "linux",
      arch: "x64",
      shells: ["bash"],
      supportedIsolationTiers: ["direct"],
      defaultIsolationTier: "direct",
    });

    const offlineProject = await server.client.project.create({
      name: "Offline Project",
      computerId: "comp-offline",
      primaryDir: collidingDir,
      additionalDirs: [],
    });
    const mismatchProject = await server.client.project.create({
      name: "Mismatch Project",
      computerId: "comp-mismatch",
      primaryDir: collidingDir,
      additionalDirs: [],
    });

    await server.runtime.store.saveSession({
      id: "sess-offline",
      title: "Offline Session",
      botId: DEFAULT_BOT_ID,
      projectId: offlineProject!.id,
      computerId: "comp-offline",
    });
    await server.runtime.store.saveSession({
      id: "sess-mismatch",
      title: "Mismatch Session",
      botId: DEFAULT_BOT_ID,
      projectId: mismatchProject!.id,
      computerId: "comp-mismatch",
    });

    const [
      offlineList,
      offlineChanges,
      offlineFileRes,
      mismatchList,
      mismatchChanges,
      mismatchFileRes,
    ] = await Promise.all([
      captureErrorCode(
        server.client.workspace.list({ sessionId: "sess-offline", path: "." })
      ),
      captureErrorCode(
        server.client.review.changes({ sessionId: "sess-offline" })
      ),
      server.app.request(
        "/api/workspace/file?sessionId=sess-offline&path=AGENTS.md",
        { headers: server.authHeaders }
      ),
      captureErrorCode(
        server.client.workspace.list({ sessionId: "sess-mismatch", path: "." })
      ),
      captureErrorCode(
        server.client.review.changes({ sessionId: "sess-mismatch" })
      ),
      server.app.request(
        "/api/workspace/file?sessionId=sess-mismatch&path=AGENTS.md",
        { headers: server.authHeaders }
      ),
    ]);
    const offlineResources = await server.client.session.listSessionResources({
      sessionId: "sess-offline",
    });
    const draftRemoteResources =
      await server.client.session.listSessionResources({
        sessionId: "non-existent-draft",
        projectId: offlineProject!.id,
      });

    // Terminal WebSocket upgrade must also fail closed with HTTP 409.
    const { httpServer, port } = await new Promise<{
      httpServer: Server;
      port: number;
    }>((resolve) => {
      const created = serve(
        { fetch: server.app.fetch, hostname: "127.0.0.1", port: 0 },
        (info) => {
          resolve({
            httpServer: created as unknown as Server,
            port: info.port,
          });
        }
      );
    });
    const closeWs = attachWebSocket(httpServer, { runtime: server.runtime });

    const upgradeStatus = async (sessionId: string): Promise<number> =>
      await new Promise<number>((resolve, reject) => {
        const ws = new NodeWebSocket(
          `ws://127.0.0.1:${String(port)}/api/terminal?sessionId=${sessionId}`,
          [WS_AUTH_SUBPROTOCOL, server.token]
        );
        ws.once("unexpected-response", (_req, res) => {
          resolve(res.statusCode ?? 0);
        });
        ws.once("open", () => {
          ws.close();
          resolve(101);
        });
        ws.once("error", reject);
      });

    try {
      const [offlineWsStatus, mismatchWsStatus] = await Promise.all([
        upgradeStatus("sess-offline"),
        upgradeStatus("sess-mismatch"),
      ]);

      expect({
        offlineList,
        offlineChanges,
        offlineFileStatus: offlineFileRes.status,
        offlineWsStatus,
        mismatchList,
        mismatchChanges,
        mismatchFileStatus: mismatchFileRes.status,
        mismatchWsStatus,
        offlineLeakedSkill: offlineResources.skills.some(
          (s) => s.name === "brain-leak"
        ),
        offlineLeakedContext: offlineResources.context.some((c) =>
          c.content.includes("SECRET_BRAIN_HOST_AGENTS")
        ),
        draftLeakedSkill: draftRemoteResources.skills.some(
          (s) => s.name === "brain-leak"
        ),
        draftLeakedContext: draftRemoteResources.context.some((c) =>
          c.content.includes("SECRET_BRAIN_HOST_AGENTS")
        ),
      }).toStrictEqual({
        offlineList: "COMPUTER_UNAVAILABLE",
        offlineChanges: "COMPUTER_UNAVAILABLE",
        offlineFileStatus: 409,
        offlineWsStatus: 409,
        mismatchList: "COMPUTER_UNAVAILABLE",
        mismatchChanges: "COMPUTER_UNAVAILABLE",
        mismatchFileStatus: 409,
        mismatchWsStatus: 409,
        offlineLeakedSkill: false,
        offlineLeakedContext: false,
        draftLeakedSkill: false,
        draftLeakedContext: false,
      });
    } finally {
      await closeWs();
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });
    }
  });
});
