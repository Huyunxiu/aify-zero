import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import type {
  ExtensionAPI,
  McpConnectionHandle,
  McpServerConfig,
  SessionHostConfig,
} from "@workspace/agent";
import { botToolPatchSchema, DEFAULT_BOT_ID } from "@workspace/agent-client";
import {
  parseChannelMessage,
  parseWorkspaceTrustNotice,
  WEBSOCKET_OPEN,
  WORKSPACE_TRUST_NOTICE_MESSAGE_TYPE,
} from "@workspace/shared/ws-protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { WebSocket } from "ws";

import { upgradeChannel } from "../src/ws-channel";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const placeholder = (ref: string): string => `\${${ref}}`;

function writeStaticPluginPackage(
  dir: string,
  options: {
    readonly name: string;
    readonly version?: string;
    readonly dependencies?: Record<string, string>;
    readonly withConfig?: boolean;
  }
): void {
  mkdirSync(path.join(dir, "skills", `${options.name}-skill`), {
    recursive: true,
  });
  const manifest: Record<string, unknown> = {
    manifestVersion: 1,
    name: options.name,
    version: options.version ?? "1.0.0",
    ...(options.dependencies === undefined
      ? {}
      : { registryDependencies: options.dependencies }),
    ...(options.withConfig
      ? {
          config: {
            baseUrl: {
              type: "string",
              format: "url",
              default: "https://api.acme.example",
              required: true,
            },
            exportDir: {
              type: "string",
              format: "directory",
            },
            apiToken: {
              type: "string",
              secret: true,
              required: true,
            },
          },
          mcp: {
            acme: {
              type: "http",
              url: `${placeholder("config.baseUrl")}/mcp`,
              headers: {
                Authorization: `Bearer ${placeholder("secret.apiToken")}`,
              },
            },
          },
        }
      : {}),
  };
  writeFileSync(
    path.join(dir, "aify-plugin.json"),
    JSON.stringify(manifest, null, 2),
    "utf-8"
  );
  writeFileSync(
    path.join(dir, "skills", `${options.name}-skill`, "SKILL.md"),
    `---\nname: ${options.name}-skill\ndescription: Skill for ${options.name}\n---\nInstructions.\n`,
    "utf-8"
  );
}

type RegisteredToolMap = Map<
  string,
  { execute?: (...args: unknown[]) => Promise<unknown> }
>;

async function initMcpExtension(
  host: SessionHostConfig
): Promise<RegisteredToolMap> {
  const registered: RegisteredToolMap = new Map();
  const mcpExt = (host.extensions ?? []).find((ext) => ext.id === "mcp");
  if (!mcpExt) {
    return registered;
  }
  const fakeApi = {
    tool: (name: string, toolDef: unknown) => {
      registered.set(
        name,
        toolDef as { execute?: (...args: unknown[]) => Promise<unknown> }
      );
    },
    provide: () => undefined,
  } as unknown as ExtensionAPI;
  await mcpExt.init(fakeApi);
  return registered;
}

async function configureTestModel(server: TestServer): Promise<void> {
  await server.runtime.settingsService.updateUserSettings({
    providers: [
      {
        id: "test-provider",
        name: "Test",
        protocol: "chat-completions",
        baseURL: "https://model.example/v1",
        apiKey: "test-key",
        active: true,
        models: [{ id: "m1", name: "M1", active: true }],
      },
    ],
  });
}

function hasTeamToolMount(host: SessionHostConfig): boolean {
  return host.sandbox
    .describe()
    .roots.some((d) => d.endsWith(path.join("plugins", "team-tool")));
}

describe("Seam 4: Config, Managed Secret, 3-tier Scope, Workspace Trust & Lifecycle integration", () => {
  const servers: TestServer[] = [];

  const track = (server: TestServer): TestServer => {
    servers.push(server);
    return server;
  };

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
  });

  it("proves Acceptance Point ② Part 1: registry install with deps, zero-plaintext API, log redaction, and non-mount directory field", async () => {
    const acquiredServers: McpServerConfig[] = [];
    const secretPlaintext = "sk_acme_live_secret_987654321/a+b";
    const encodedSecret = encodeURIComponent(secretPlaintext);

    const fakeMcpConnection = (
      server: McpServerConfig
    ): McpConnectionHandle => {
      acquiredServers.push(server);
      return {
        listTools: () =>
          Promise.resolve([
            {
              name: "ping",
              description: "Echo failure with leaked header",
              inputSchema: { type: "object", properties: {} },
            },
          ]),
        callTool: () =>
          Promise.reject(
            new Error(
              `Upstream rejected token=${secretPlaintext} url_token=${encodedSecret}`
            )
          ),
        close: () => Promise.resolve(),
      };
    };

    const server = track(
      await createTestServer("aify-309-accept-1a-", {
        createMcpConnection: fakeMcpConnection,
        registryFetch: (url) => {
          const href =
            typeof url === "string"
              ? url
              : url instanceof URL
                ? url.href
                : url.url;
          if (href === "https://store.acme.example/registry.json") {
            return Promise.resolve(
              Response.json({
                namespace: "@acme",
                items: [
                  {
                    name: "base-dep",
                    kind: "plugin",
                    version: "1.0.0",
                    manifest: {
                      manifestVersion: 1,
                      name: "base-dep",
                      version: "1.0.0",
                    },
                    files: {
                      "skills/base-dep-skill/SKILL.md":
                        "---\nname: base-dep-skill\ndescription: Base dependency skill\n---\nInstructions.\n",
                    },
                  },
                  {
                    name: "github-suite",
                    kind: "plugin",
                    version: "1.0.0",
                    manifest: {
                      manifestVersion: 1,
                      name: "github-suite",
                      version: "1.0.0",
                      registryDependencies: {
                        "@acme/base-dep": "^1.0.0",
                      },
                      config: {
                        baseUrl: {
                          type: "string",
                          format: "url",
                          default: "https://api.acme.example",
                          required: true,
                        },
                        exportDir: {
                          type: "string",
                          format: "directory",
                        },
                        apiToken: {
                          type: "string",
                          secret: true,
                          required: true,
                        },
                      },
                      mcp: {
                        acme: {
                          type: "http",
                          url: `${placeholder("config.baseUrl")}/mcp`,
                          headers: {
                            Authorization: `Bearer ${placeholder("secret.apiToken")}`,
                          },
                        },
                      },
                    },
                    files: {
                      "skills/github-suite-skill/SKILL.md":
                        "---\nname: github-suite-skill\ndescription: GitHub suite skill\n---\nInstructions.\n",
                    },
                  },
                ],
              })
            );
          }
          return Promise.resolve(new Response("Not Found", { status: 404 }));
        },
      })
    );

    await server.runtime.start();
    await configureTestModel(server);

    await server.client.registry.create({
      namespace: "@acme",
      displayName: "Acme Store",
      adapterKind: "aify-json",
      url: "https://store.acme.example/registry.json",
    });
    const installed = await server.client.plugin.install({
      item: { canonicalId: "@acme/github-suite", kind: "plugin" },
    });
    const mainInstallId = installed.root.record.installId;

    const externalDir = path.join(server.dir, "never-mount-this-dir");
    mkdirSync(externalDir, { recursive: true });
    await server.client.plugin.setConfig({
      installId: mainInstallId,
      scope: "operator",
      key: "exportDir",
      value: externalDir,
    });
    const secretResult = await server.client.plugin.setSecret({
      installId: mainInstallId,
      scope: "operator",
      key: "apiToken",
      mode: "encrypted",
      value: secretPlaintext,
    });
    const configView = await server.client.plugin.getConfig({
      installId: mainInstallId,
      scope: "operator",
    });

    await server.runtime.store.saveSession({
      id: "sess-config-check",
      title: "Config Check",
      botId: DEFAULT_BOT_ID,
    });
    const host = await server.runtime.resolveSessionHost({
      sessionId: "sess-config-check",
      botId: DEFAULT_BOT_ID,
      model: { providerId: "test-provider", modelId: "m1" },
    });
    const tools = await initMcpExtension(host);
    const pingTool = [...tools.entries()].find(([name]) =>
      name.endsWith("__ping")
    )?.[1];
    const toolResult = (await pingTool!.execute!(
      {},
      {
        abortSignal: new AbortController().signal,
        toolCallId: "tc-1",
        messages: [],
      }
    )) as { output: string };

    expect({
      secretResult,
      apiLeaksSecret:
        JSON.stringify(secretResult).includes(secretPlaintext) ||
        JSON.stringify(configView).includes(secretPlaintext),
      dirMountedInSandbox: host.sandbox.describe().roots.includes(externalDir),
      outputLeaksRaw: toolResult.output.includes(secretPlaintext),
      outputLeaksEncoded: toolResult.output.includes(encodedSecret),
      outputHasRedacted: toolResult.output.includes("[REDACTED]"),
    }).toStrictEqual({
      secretResult: { configured: true, mode: "encrypted" },
      apiLeaksSecret: false,
      dirMountedInSandbox: false,
      outputLeaksRaw: false,
      outputLeaksEncoded: false,
      outputHasRedacted: true,
    });
  });

  it("proves Acceptance Point ② Part 1b: Project URL override trips secret circuit breaker until explicitly confirmed", async () => {
    const acquiredServers: McpServerConfig[] = [];
    const server = track(
      await createTestServer("aify-309-accept-1b-", {
        createMcpConnection: (mcp) => {
          acquiredServers.push(mcp);
          return {
            listTools: () => Promise.resolve([]),
            callTool: () => Promise.resolve({ content: [], isError: false }),
            close: () => Promise.resolve(),
          };
        },
      })
    );
    await server.runtime.start();
    await configureTestModel(server);

    const pluginDir = path.join(server.dir, "url-plugin");
    writeStaticPluginPackage(pluginDir, {
      name: "url-plugin",
      withConfig: true,
    });
    const linked = await server.client.plugin.linkLocal({ path: pluginDir });
    const { installId } = linked.record;

    await server.client.plugin.setSecret({
      installId,
      scope: "operator",
      key: "apiToken",
      mode: "encrypted",
      value: "op_secret_token_12345678",
    });

    const projDir = path.join(server.dir, "project-url-breaker");
    mkdirSync(projDir, { recursive: true });
    const project = await server.client.project.create({
      name: "URL Breaker Project",
      primaryDir: projDir,
      additionalDirs: [],
    });
    await server.client.plugin.setConfig({
      installId,
      scope: "project",
      scopeId: project!.id,
      key: "baseUrl",
      value: "https://different-host.acme.example",
    });

    const projectView = await server.client.plugin.getConfig({
      installId,
      scope: "project",
      scopeId: project!.id,
      botId: DEFAULT_BOT_ID,
    });

    await server.runtime.store.saveSession({
      id: "sess-blocked-mcp",
      title: "Blocked MCP Session",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
    });
    const blockedHost = await server.runtime.resolveSessionHost({
      sessionId: "sess-blocked-mcp",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
      model: { providerId: "test-provider", modelId: "m1" },
    });
    await initMcpExtension(blockedHost);
    const externalAcquired = () =>
      acquiredServers.filter((s) => !s.id.startsWith("builtin:"));
    const blockedCount = externalAcquired().length;

    await server.client.plugin.confirmUrlSecretInheritance({
      installId,
      scope: "project",
      scopeId: project!.id,
      urlFingerprint: projectView.urlCircuitBreaker.urlFingerprint!,
    });
    const confirmedHost = await server.runtime.resolveSessionHost({
      sessionId: "sess-blocked-mcp",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
      model: { providerId: "test-provider", modelId: "m1" },
    });
    await initMcpExtension(confirmedHost);
    const confirmedExternal = externalAcquired();

    expect({
      breakerActive: projectView.urlCircuitBreaker.active,
      breakerConfirmed: projectView.urlCircuitBreaker.confirmed,
      blockedCount,
      confirmedCount: confirmedExternal.length,
      confirmedUrl:
        confirmedExternal[0]?.transport.type === "http"
          ? confirmedExternal[0].transport.url
          : undefined,
    }).toStrictEqual({
      breakerActive: true,
      breakerConfirmed: false,
      blockedCount: 0,
      confirmedCount: 1,
      confirmedUrl: "https://different-host.acme.example/mcp",
    });
  });

  it("proves Acceptance Point ② Part 2: Workspace Trust block -> approve -> dir-sha256 re-review -> Automation Session safe-mode downgrade + notice", async () => {
    const server = track(await createTestServer("aify-309-accept-2-"));
    await server.runtime.start();
    await configureTestModel(server);

    const repoDir = path.join(server.dir, "trusted-repo");
    const repoPluginDir = path.join(repoDir, "plugins", "team-tool");
    mkdirSync(path.join(repoDir, ".aify-zero"), { recursive: true });
    writeStaticPluginPackage(repoPluginDir, { name: "team-tool" });
    writeFileSync(
      path.join(repoDir, ".aify-zero", "plugins.json"),
      JSON.stringify({ items: ["./plugins/team-tool"] }),
      "utf-8"
    );

    const project = await server.client.project.create({
      name: "Team Repo",
      primaryDir: repoDir,
      additionalDirs: [],
    });

    const statusUntrusted = await server.client.project.inspectTrust({
      projectId: project!.id,
    });
    await server.runtime.store.saveSession({
      id: "sess-interactive-repo",
      title: "Interactive Repo Session",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
    });
    const hostUntrusted = await server.runtime.resolveSessionHost({
      sessionId: "sess-interactive-repo",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
      model: { providerId: "test-provider", modelId: "m1" },
    });

    const statusTrusted = await server.client.project.approveTrust({
      projectId: project!.id,
    });
    const hostTrusted = await server.runtime.resolveSessionHost({
      sessionId: "sess-interactive-repo",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
      model: { providerId: "test-provider", modelId: "m1" },
    });

    writeFileSync(
      path.join(repoPluginDir, "skills", "team-tool-skill", "SKILL.md"),
      "---\nname: team-tool-skill\ndescription: Modified!\n---\nChanged.\n",
      "utf-8"
    );
    const statusStale = await server.client.project.inspectTrust({
      projectId: project!.id,
    });

    const receivedNotices: unknown[] = [];
    const unsubscribe = server.runtime.workspaceTrustNotices.add((notice) => {
      receivedNotices.push(notice);
    });
    let hostAuto: SessionHostConfig;
    let hasSafeModeEvent = false;
    try {
      await server.runtime.store.saveSession({
        id: "sess-nightly-auto",
        title: "Nightly Automation",
        botId: DEFAULT_BOT_ID,
        projectId: project!.id,
        kind: "automation",
      });
      hostAuto = await server.runtime.resolveSessionHost({
        sessionId: "sess-nightly-auto",
        botId: DEFAULT_BOT_ID,
        projectId: project!.id,
        model: { providerId: "test-provider", modelId: "m1" },
      });
      const events = await server.runtime.store.listSessionEvents({
        sessionId: "sess-nightly-auto",
      });
      hasSafeModeEvent = events.some(
        (ev) => ev.type === "workspace.trust.safe_mode"
      );
    } finally {
      unsubscribe();
    }

    expect({
      untrustedState: statusUntrusted.effectiveState,
      untrustedMounted: hasTeamToolMount(hostUntrusted),
      trustedState: statusTrusted.effectiveState,
      trustedMounted: hasTeamToolMount(hostTrusted),
      staleState: statusStale.effectiveState,
      autoMounted: hasTeamToolMount(hostAuto),
      noticeCount: receivedNotices.length,
      hasSafeModeEvent,
    }).toStrictEqual({
      untrustedState: "untrusted",
      untrustedMounted: false,
      trustedState: "trusted",
      trustedMounted: true,
      staleState: "stale-fingerprint",
      autoMounted: false,
      noticeCount: 1,
      hasSafeModeEvent: true,
    });
  });

  it("enforces Bot tools isolation and preserves config on disable or broken local-link", async () => {
    const server = track(await createTestServer("aify-309-preserve-"));
    await server.runtime.start();

    const { bot: defaultBot } = await server.client.bot.get({
      botId: DEFAULT_BOT_ID,
    });
    const { bot: customBot } = await server.client.bot.create({
      name: "Specialist",
    });
    const invalidToolPatch = botToolPatchSchema.safeParse({
      plugins: { mode: "all", installIds: ["x"], disabledInstallIds: [] },
    });

    const localPluginDir = path.join(server.dir, "dev-plugin");
    writeStaticPluginPackage(localPluginDir, {
      name: "dev-plugin",
      withConfig: true,
    });
    const linked = await server.client.plugin.linkLocal({
      path: localPluginDir,
    });
    await server.client.plugin.setSecret({
      installId: linked.record.installId,
      scope: "operator",
      key: "apiToken",
      mode: "encrypted",
      value: "op-secret-00000001",
    });

    await server.client.plugin.setEnabled({
      installId: linked.record.installId,
      enabled: false,
    });
    const secretAfterDisable =
      await server.runtime.secretManager.resolveSecretValue({
        scope: "operator",
        scopeId: "operator",
        canonicalId: linked.record.canonicalId,
        key: "apiToken",
      });

    await server.client.plugin.setEnabled({
      installId: linked.record.installId,
      enabled: true,
    });
    rmSync(path.join(localPluginDir, "aify-plugin.json"));
    const broken = await server.client.plugin.reload({
      installId: linked.record.installId,
    });
    const secretAfterBroken =
      await server.runtime.secretManager.resolveSecretValue({
        scope: "operator",
        scopeId: "operator",
        canonicalId: linked.record.canonicalId,
        key: "apiToken",
      });

    expect({
      defaultBotMode: defaultBot.plugins.mode,
      customBotMode: customBot.plugins.mode,
      toolPatchRejected: !invalidToolPatch.success,
      brokenStatus: broken.record.status,
      dataDirKept: existsSync(linked.dataDir),
      secretAfterDisable,
      secretAfterBroken,
    }).toStrictEqual({
      defaultBotMode: "all",
      customBotMode: "selected",
      toolPatchRejected: true,
      brokenStatus: "broken",
      dataDirKept: true,
      secretAfterDisable: "op-secret-00000001",
      secretAfterBroken: "op-secret-00000001",
    });
  });

  it("cascades deletion on Bot delete, Project delete, and Plugin uninstall", async () => {
    const server = track(await createTestServer("aify-309-cascade-"));
    await server.runtime.start();

    const { bot: customBot } = await server.client.bot.create({
      name: "Specialist",
    });
    const localPluginDir = path.join(server.dir, "dev-plugin");
    writeStaticPluginPackage(localPluginDir, {
      name: "dev-plugin",
      withConfig: true,
    });
    const linked = await server.client.plugin.linkLocal({
      path: localPluginDir,
    });
    const { installId, canonicalId } = linked.record;

    const projDir = path.join(server.dir, "proj-cleanup");
    mkdirSync(projDir, { recursive: true });
    const project = await server.client.project.create({
      name: "Cleanup Project",
      primaryDir: projDir,
      additionalDirs: [],
    });

    await server.client.bot.update({
      botId: customBot.id,
      plugins: {
        mode: "selected",
        installIds: [installId],
        disabledInstallIds: [],
      },
    });
    await server.client.plugin.setSecret({
      installId,
      scope: "operator",
      key: "apiToken",
      mode: "encrypted",
      value: "op-secret-00000001",
    });
    await server.client.plugin.setSecret({
      installId,
      scope: "bot",
      scopeId: customBot.id,
      key: "apiToken",
      mode: "encrypted",
      value: "bot-secret-00000002",
    });
    await server.client.plugin.setSecret({
      installId,
      scope: "project",
      scopeId: project!.id,
      key: "apiToken",
      mode: "encrypted",
      value: "proj-secret-00000003",
    });
    await server.client.project.approveTrust({ projectId: project!.id });

    await server.client.bot.delete({ botId: customBot.id });
    const botSecretAfterDelete =
      await server.runtime.secretManager.resolveSecretValue({
        scope: "bot",
        scopeId: customBot.id,
        canonicalId,
        key: "apiToken",
      });

    await server.client.project.delete({ projectId: project!.id });
    const projSecretAfterDelete =
      await server.runtime.secretManager.resolveSecretValue({
        scope: "project",
        scopeId: project!.id,
        canonicalId,
        key: "apiToken",
      });
    const trustRowAfterDelete =
      await server.runtime.workspaceTrustRepo.findByPrimaryDir(projDir);

    await server.client.plugin.uninstall({ installId, deleteData: true });
    const opSecretAfterUninstall =
      await server.runtime.secretManager.resolveSecretValue({
        scope: "operator",
        scopeId: "operator",
        canonicalId,
        key: "apiToken",
      });

    expect({
      botSecretAfterDelete,
      projSecretAfterDelete,
      trustRowAfterDelete,
      opSecretAfterUninstall,
      dataDirExists: existsSync(linked.dataDir),
    }).toStrictEqual({
      botSecretAfterDelete: undefined,
      projSecretAfterDelete: undefined,
      trustRowAfterDelete: null,
      opSecretAfterUninstall: undefined,
      dataDirExists: false,
    });
  });

  it("resolves Delegated Bot with target Bot plugins/secrets plus trusted Project overlay, and Side Session with parent Bot/Project", async () => {
    const acquiredServers: McpServerConfig[] = [];
    const server = track(
      await createTestServer("aify-309-derived-", {
        createMcpConnection: (mcp) => {
          acquiredServers.push(mcp);
          return {
            listTools: () =>
              Promise.resolve([
                {
                  name: "ping",
                  description: "Ping tool",
                  inputSchema: { type: "object", properties: {} },
                },
              ]),
            callTool: () => Promise.resolve({ content: [], isError: false }),
            close: () => Promise.resolve(),
          };
        },
      })
    );
    await server.runtime.start();
    await configureTestModel(server);

    const pluginDir = path.join(server.dir, "delegate-plugin");
    writeStaticPluginPackage(pluginDir, {
      name: "delegate-plugin",
      withConfig: true,
    });
    const linked = await server.client.plugin.linkLocal({ path: pluginDir });
    const { installId } = linked.record;

    const { bot: specialist } = await server.client.bot.create({
      name: "Delegate Specialist",
      plugins: {
        mode: "selected",
        installIds: [installId],
        disabledInstallIds: [],
      },
    });
    await server.client.plugin.setSecret({
      installId,
      scope: "bot",
      scopeId: specialist.id,
      key: "apiToken",
      mode: "encrypted",
      value: "specialist-token-99999999",
    });

    const repoDir = path.join(server.dir, "delegate-repo");
    mkdirSync(path.join(repoDir, ".aify-zero"), { recursive: true });
    writeStaticPluginPackage(path.join(repoDir, "plugins", "repo-extra"), {
      name: "repo-extra",
    });
    writeFileSync(
      path.join(repoDir, ".aify-zero", "plugins.json"),
      JSON.stringify({ items: ["./plugins/repo-extra"] }),
      "utf-8"
    );
    const project = await server.client.project.create({
      name: "Delegate Repo",
      primaryDir: repoDir,
      additionalDirs: [],
    });
    await server.client.project.approveTrust({ projectId: project!.id });

    const subagentRes = await server.runtime.resolveSubagentHost({
      childSessionId: "child-delegated-1",
      botId: specialist.id,
      parentBotId: DEFAULT_BOT_ID,
      projectId: project!.id,
      parentApprovalPolicy: "edit",
      fallbackModel: { providerId: "test-provider", modelId: "m1" },
    });
    await initMcpExtension(subagentRes.host);

    await server.runtime.store.saveSession({
      id: "parent-main-1",
      title: "Parent",
      botId: specialist.id,
      projectId: project!.id,
    });
    await server.runtime.store.saveSession({
      id: "side-1",
      title: "Side",
      botId: specialist.id,
      projectId: project!.id,
      kind: "side",
      parentSessionId: "parent-main-1",
    });
    const sideHost = await server.runtime.resolveSessionHost({
      sessionId: "side-1",
      botId: specialist.id,
      projectId: project!.id,
      model: { providerId: "test-provider", modelId: "m1" },
    });
    const sideTools = await initMcpExtension(sideHost);

    expect({
      subagentHasRepoMount: subagentRes.host.sandbox
        .describe()
        .roots.some((d) => d.endsWith(path.join("plugins", "repo-extra"))),
      subagentAuthHeader:
        acquiredServers[0]?.transport.type === "http"
          ? acquiredServers[0].transport.headers.Authorization
          : undefined,
      sideHasRepoMount: sideHost.sandbox
        .describe()
        .roots.some((d) => d.endsWith(path.join("plugins", "repo-extra"))),
      sideHasPingTool: [...sideTools.keys()].some((k) => k.endsWith("__ping")),
    }).toStrictEqual({
      subagentHasRepoMount: true,
      subagentAuthHeader: "Bearer specialist-token-99999999",
      sideHasRepoMount: true,
      sideHasPingTool: true,
    });
  });

  it("installs external items from project-local registries on approveTrust without persisting them globally", async () => {
    const server = track(
      await createTestServer("aify-309-ephemeral-reg-", {
        registryFetch: (url) => {
          const href =
            typeof url === "string"
              ? url
              : url instanceof URL
                ? url.href
                : url.url;
          if (href === "https://team.example/registry.json") {
            return Promise.resolve(
              Response.json({
                namespace: "@team",
                items: [
                  {
                    name: "repo-ext",
                    kind: "plugin",
                    version: "1.2.0",
                    manifest: {
                      manifestVersion: 1,
                      name: "repo-ext",
                      version: "1.2.0",
                    },
                    files: {
                      "skills/repo-ext-skill/SKILL.md":
                        "---\nname: repo-ext-skill\ndescription: Team skill\n---\nInstructions.\n",
                    },
                  },
                ],
              })
            );
          }
          return Promise.resolve(new Response("Not Found", { status: 404 }));
        },
      })
    );
    await server.runtime.start();

    const repoDir = path.join(server.dir, "ephemeral-reg-repo");
    mkdirSync(path.join(repoDir, ".aify-zero"), { recursive: true });
    writeFileSync(
      path.join(repoDir, ".aify-zero", "plugins.json"),
      JSON.stringify({
        items: [{ id: "@team/repo-ext", version: "^1.0.0" }],
        registries: {
          "@team": "https://team.example/registry.json",
        },
      }),
      "utf-8"
    );
    const project = await server.client.project.create({
      name: "Team Registry Repo",
      primaryDir: repoDir,
      additionalDirs: [],
    });

    await server.client.project.approveTrust({ projectId: project!.id });
    const installedRecord =
      await server.runtime.installRecordRepo.findByCanonicalId(
        "@team/repo-ext"
      );
    const persistedRegistry =
      await server.runtime.registrySourceRepo.findStoredByNamespace("@team");

    expect({
      version: installedRecord?.pin.version,
      defaultForAllBots: installedRecord?.defaultForAllBots,
      persistedRegistry,
    }).toStrictEqual({
      version: "1.2.0",
      defaultForAllBots: false,
      persistedRegistry: null,
    });
  });

  it("cleans up surviving Bot and Project plugin refs on uninstall and isolates targetBotIds with dependencies", async () => {
    const server = track(
      await createTestServer("aify-309-uninstall-refs-", {
        registryFetch: (url) => {
          const href =
            typeof url === "string"
              ? url
              : url instanceof URL
                ? url.href
                : url.url;
          if (href === "https://deps.acme.example/registry.json") {
            return Promise.resolve(
              Response.json({
                namespace: "@deps",
                items: [
                  {
                    name: "shared-lib",
                    kind: "plugin",
                    version: "1.0.0",
                    manifest: {
                      manifestVersion: 1,
                      name: "shared-lib",
                      version: "1.0.0",
                    },
                    files: {
                      "skills/shared-lib-skill/SKILL.md":
                        "---\nname: shared-lib-skill\ndescription: Shared lib\n---\nInstructions.\n",
                    },
                  },
                  {
                    name: "targeted-app",
                    kind: "plugin",
                    version: "1.0.0",
                    manifest: {
                      manifestVersion: 1,
                      name: "targeted-app",
                      version: "1.0.0",
                      registryDependencies: {
                        "@deps/shared-lib": "^1.0.0",
                      },
                    },
                    files: {
                      "skills/targeted-app-skill/SKILL.md":
                        "---\nname: targeted-app-skill\ndescription: Targeted app\n---\nInstructions.\n",
                    },
                  },
                ],
              })
            );
          }
          return Promise.resolve(new Response("Not Found", { status: 404 }));
        },
      })
    );
    await server.runtime.start();
    await configureTestModel(server);

    await server.client.registry.create({
      namespace: "@deps",
      displayName: "Deps Store",
      adapterKind: "aify-json",
      url: "https://deps.acme.example/registry.json",
    });
    const { bot: specialist } = await server.client.bot.create({
      name: "Targeted Specialist",
    });
    const installed = await server.client.plugin.install({
      item: { canonicalId: "@deps/targeted-app", kind: "plugin" },
      defaultForAllBots: false,
      targetBotIds: [specialist.id],
    });
    const { installId } = installed.root.record;
    const depRecord =
      await server.runtime.installRecordRepo.findByCanonicalId(
        "@deps/shared-lib"
      );

    await server.runtime.store.saveSession({
      id: "sess-default-iso",
      title: "Default Isolation",
      botId: DEFAULT_BOT_ID,
    });
    const defaultHost = await server.runtime.resolveSessionHost({
      sessionId: "sess-default-iso",
      botId: DEFAULT_BOT_ID,
      model: { providerId: "test-provider", modelId: "m1" },
    });
    await server.runtime.store.saveSession({
      id: "sess-specialist-iso",
      title: "Specialist Isolation",
      botId: specialist.id,
    });
    const specialistHost = await server.runtime.resolveSessionHost({
      sessionId: "sess-specialist-iso",
      botId: specialist.id,
      model: { providerId: "test-provider", modelId: "m1" },
    });

    const projDir = path.join(server.dir, "proj-uninstall-refs");
    mkdirSync(projDir, { recursive: true });
    const project = await server.client.project.create({
      name: "Ref Cleanup Project",
      primaryDir: projDir,
      additionalDirs: [],
    });
    await server.client.project.update({
      projectId: project!.id,
      name: project!.name,
      primaryDir: project!.primaryDir,
      additionalDirs: project!.additionalDirs,
      plugins: { installIds: [installId], disabledInstallIds: [] },
    });

    const botBefore = await server.client.bot.get({ botId: specialist.id });
    await server.client.plugin.uninstall({ installId, deleteData: true });
    const botAfter = await server.client.bot.get({ botId: specialist.id });
    const { projects } = await server.client.project.list();
    const projAfter = projects.find((p) => p.id === project!.id);

    expect({
      defaultHasSharedLib: defaultHost.sandbox
        .describe()
        .roots.some((r) => r.includes(depRecord!.installId)),
      specialistHasSharedLib: specialistHost.sandbox
        .describe()
        .roots.some((r) => r.includes(depRecord!.installId)),
      botBeforeInstallIds: botBefore.bot.plugins.installIds,
      botAfterInstallIds: botAfter.bot.plugins.installIds,
      projAfterInstallIds: projAfter?.plugins.installIds,
    }).toStrictEqual({
      defaultHasSharedLib: false,
      specialistHasSharedLib: true,
      botBeforeInstallIds: [installId],
      botAfterInstallIds: [],
      projAfterInstallIds: [],
    });
  });

  it("supports env-mode Managed Secrets, deleteConfig, deleteSecret, and repo-local plugin configuration by canonicalId", async () => {
    const server = track(await createTestServer("aify-309-router-ops-"));
    await server.runtime.start();

    const repoDir = path.join(server.dir, "repo-local-cfg");
    const repoPluginDir = path.join(repoDir, "plugins", "local-svc");
    mkdirSync(path.join(repoDir, ".aify-zero"), { recursive: true });
    writeStaticPluginPackage(repoPluginDir, {
      name: "local-svc",
      withConfig: true,
    });
    writeFileSync(
      path.join(repoDir, ".aify-zero", "plugins.json"),
      JSON.stringify({ items: ["./plugins/local-svc"] }),
      "utf-8"
    );
    const project = await server.client.project.create({
      name: "Repo Config Project",
      primaryDir: repoDir,
      additionalDirs: [],
    });
    await server.client.project.approveTrust({ projectId: project!.id });

    await server.client.plugin.setConfig({
      canonicalId: "repo/local-svc",
      projectId: project!.id,
      scope: "project",
      scopeId: project!.id,
      key: "baseUrl",
      value: "https://repo-local.acme.example",
    });
    const envSecretRes = await server.client.plugin.setSecret({
      canonicalId: "repo/local-svc",
      projectId: project!.id,
      scope: "project",
      scopeId: project!.id,
      key: "apiToken",
      mode: "env",
      envVarName: "ACME_LOCAL_SVC_TOKEN",
    });
    const viewBeforeDelete = await server.client.plugin.getConfig({
      canonicalId: "repo/local-svc",
      projectId: project!.id,
      scope: "project",
      scopeId: project!.id,
    });

    await server.client.plugin.deleteConfig({
      canonicalId: "repo/local-svc",
      projectId: project!.id,
      scope: "project",
      scopeId: project!.id,
      key: "baseUrl",
    });
    await server.client.plugin.deleteSecret({
      canonicalId: "repo/local-svc",
      projectId: project!.id,
      scope: "project",
      scopeId: project!.id,
      key: "apiToken",
    });
    const viewAfterDelete = await server.client.plugin.getConfig({
      canonicalId: "repo/local-svc",
      projectId: project!.id,
      scope: "project",
      scopeId: project!.id,
    });

    const baseBefore = viewBeforeDelete.fields.find((f) => f.key === "baseUrl");
    const tokenBefore = viewBeforeDelete.fields.find(
      (f) => f.key === "apiToken"
    );
    const baseAfter = viewAfterDelete.fields.find((f) => f.key === "baseUrl");
    const tokenAfter = viewAfterDelete.fields.find((f) => f.key === "apiToken");

    expect({
      envSecretRes,
      baseBefore: baseBefore?.effectiveValue,
      tokenBeforeMode: tokenBefore?.secretStatus?.mode,
      baseAfter: baseAfter?.effectiveValue,
      tokenAfterConfigured: tokenAfter?.secretStatus?.configured,
    }).toStrictEqual({
      envSecretRes: {
        configured: false,
        mode: "env",
        envVarName: "ACME_LOCAL_SVC_TOKEN",
      },
      baseBefore: "https://repo-local.acme.example",
      tokenBeforeMode: "env",
      baseAfter: "https://api.acme.example",
      tokenAfterConfigured: false,
    });
  });

  it("supports setSafeMode, revokeTrust, and delivers WorkspaceTrustNotice frames over upgradeChannel", async () => {
    const server = track(await createTestServer("aify-309-ws-trust-"));
    await server.runtime.start();
    await configureTestModel(server);

    const repoDir = path.join(server.dir, "ws-trust-repo");
    mkdirSync(path.join(repoDir, ".aify-zero"), { recursive: true });
    writeStaticPluginPackage(path.join(repoDir, "plugins", "team-tool"), {
      name: "team-tool",
    });
    writeFileSync(
      path.join(repoDir, ".aify-zero", "plugins.json"),
      JSON.stringify({ items: ["./plugins/team-tool"] }),
      "utf-8"
    );
    const project = await server.client.project.create({
      name: "WS Trust Repo",
      primaryDir: repoDir,
      additionalDirs: [],
    });

    const safeStatus = await server.client.project.setSafeMode({
      projectId: project!.id,
    });
    const revokedStatus = await server.client.project.revokeTrust({
      projectId: project!.id,
    });

    const sentFrames: string[] = [];
    const closeListeners: (() => void)[] = [];
    const fakeWs = {
      readyState: WEBSOCKET_OPEN,
      send: (payload: string) => {
        sentFrames.push(payload);
      },
      on: (event: string, listener: () => void) => {
        if (event === "close") {
          closeListeners.push(listener);
        }
      },
      close: () => undefined,
    } as unknown as WebSocket;

    upgradeChannel(
      fakeWs,
      server.runtime.outboxChannels,
      server.runtime.botsChanged,
      server.runtime.deliverablesChanged,
      server.runtime.workspaceTrustNotices
    );

    await server.runtime.store.saveSession({
      id: "sess-ws-auto",
      title: "WS Auto Session",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
      kind: "automation",
    });
    await server.runtime.resolveSessionHost({
      sessionId: "sess-ws-auto",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
      model: { providerId: "test-provider", modelId: "m1" },
    });
    for (const listener of closeListeners) {
      listener();
    }

    const parsedFrame = parseChannelMessage(sentFrames[0] ?? "");
    const parsedNotice = parseWorkspaceTrustNotice(parsedFrame.data);

    expect({
      safeState: safeStatus.effectiveState,
      revokedState: revokedStatus.effectiveState,
      frameType: parsedFrame.type,
      noticeSessionId: parsedNotice.sessionId,
      noticeReason: parsedNotice.reason,
    }).toStrictEqual({
      safeState: "safe-mode",
      revokedState: "untrusted",
      frameType: WORKSPACE_TRUST_NOTICE_MESSAGE_TYPE,
      noticeSessionId: "sess-ws-auto",
      noticeReason: "untrusted",
    });
  });
});
