import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { MCPTransport } from "@ai-sdk/mcp";
import type { BotPluginsConfig } from "@workspace/agent-client";
import type { GenericPluginSessionContext } from "@workspace/shared/plugin";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createBuiltInPluginStateRepository } from "../src/plugin/builtin-plugin-state.repository";
import { BuiltInPluginRegistry } from "../src/plugin/builtin-plugins";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const DEFAULT_BOT_PLUGINS: BotPluginsConfig = {
  mode: "all",
  installIds: [],
  disabledInstallIds: [],
};

function createMinimalMcpTransport(onClose?: () => void): MCPTransport {
  const transport: MCPTransport = {
    start: () => Promise.resolve(),
    send: (message) => {
      const msg = message as { id?: number | string; method?: string };
      if (msg.id === undefined) {
        return Promise.resolve();
      }
      if (msg.method === "initialize") {
        transport.onmessage?.({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "fixture", version: "1.0.0" },
          },
        });
      } else if (msg.method === "tools/list") {
        transport.onmessage?.({
          jsonrpc: "2.0",
          id: msg.id,
          result: { tools: [] },
        });
      }
      return Promise.resolve();
    },
    close: () => {
      onClose?.();
      return Promise.resolve();
    },
  };
  return transport;
}

describe("Built-in Plugin config RPC", () => {
  const servers: TestServer[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reads and writes the config of a Built-in Plugin by builtin install id", async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), "aify-builtin-config-"));
    tempDirs.push(dataDir);
    const server = await createTestServer("aify-builtin-config-", {
      builtInPlugins: (registry) => {
        registry.register({
          canonicalId: "@aify/config-fixture",
          dataDir,
          manifest: {
            manifestVersion: 1,
            name: "config-fixture",
            version: "1.0.0",
            config: {
              greeting: { type: "string", default: "hello" },
            },
            ui: {
              panelTabs: [
                {
                  id: "plain",
                  title: "Plain View",
                  entry: "ui://aify-config-fixture/plain",
                },
              ],
            },
          },
        });
      },
    });
    servers.push(server);

    const view = await server.client.plugin.getConfig({
      installId: "builtin:@aify/config-fixture",
      scope: "operator",
    });
    expect(view.canonicalId).toBe("@aify/config-fixture");
    expect(view.fields).toHaveLength(1);
    expect(view.fields[0]).toMatchObject({
      key: "greeting",
      effectiveValue: "hello",
      valueOrigin: "default",
    });

    await server.client.plugin.setConfig({
      installId: "builtin:@aify/config-fixture",
      scope: "operator",
      key: "greeting",
      value: "hi",
    });
    const saved = await server.client.plugin.getConfig({
      installId: "builtin:@aify/config-fixture",
      scope: "operator",
    });
    expect(saved.fields[0]).toMatchObject({
      key: "greeting",
      effectiveValue: "hi",
      valueOrigin: "operator",
    });
  });

  test("returns the empty config view for the @aify/artifacts Built-in Plugin", async () => {
    const server = await createTestServer("aify-artifacts-config-");
    servers.push(server);

    const view = await server.client.plugin.getConfig({
      installId: "builtin:@aify/artifacts",
      scope: "operator",
    });
    expect(view.canonicalId).toBe("@aify/artifacts");
    expect(view.fields).toStrictEqual([]);
  });

  test("rejects an unknown Built-in Plugin install id", async () => {
    const server = await createTestServer("aify-missing-builtin-config-");
    servers.push(server);

    await expect(
      server.client.plugin.getConfig({
        installId: "builtin:@aify/missing",
        scope: "operator",
      })
    ).rejects.toMatchObject({ code: "PLUGIN_NOT_FOUND" });
  });

  test("enforces needs-config gating, injects config & Managed Secrets, redacts secrets, and keeps transportDigest session-independent", async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), "aify-builtin-runtime-"));
    tempDirs.push(dataDir);
    const seenContexts: GenericPluginSessionContext[] = [];

    const server = await createTestServer("aify-builtin-runtime-", {
      builtInPlugins: (registry) => {
        registry.register({
          canonicalId: "@aify/secret-fixture",
          dataDir,
          manifest: {
            manifestVersion: 1,
            name: "secret-fixture",
            version: "1.0.0",
            config: {
              apiKey: {
                type: "string",
                secret: true,
                required: true,
                title: "API Key",
              },
              baseURL: {
                type: "string",
                format: "url",
                default: "https://api.example.test",
                title: "Base URL",
              },
            },
          },
          inProcessServers: {
            main: {
              exposure: "direct",
              createTransport: (context) => {
                seenContexts.push(context);
                return createMinimalMcpTransport();
              },
            },
          },
        });
      },
    });
    servers.push(server);

    const beforeView = await server.client.plugin.getConfig({
      installId: "builtin:@aify/secret-fixture",
      scope: "operator",
    });
    const diagBefore = await server.client.plugin.diagnosticsGlobal();
    const unresolved =
      await server.runtime.sessionPluginResolver.resolveForSession({
        sessionId: "sess-unconfigured",
        sessionKind: "main",
        botId: "default",
        botPlugins: DEFAULT_BOT_PLUGINS,
      });
    expect({
      componentHealth: beforeView.componentHealth,
      hasNeedsConfigDiag: diagBefore.items.some(
        (item) =>
          item.code === "needs-config" &&
          item.canonicalId === "@aify/secret-fixture"
      ),
      mountedBeforeConfig: unresolved.mcpServers.some(
        (s) => s.runtime?.canonicalId === "@aify/secret-fixture"
      ),
    }).toMatchObject({
      componentHealth: [
        {
          componentType: "mcp",
          componentKey: "mcp:main",
          state: "needs-config",
          missingKeys: ["apiKey"],
        },
      ],
      hasNeedsConfigDiag: true,
      mountedBeforeConfig: false,
    });

    const secretValue = "sk-test-super-secret-value-987654";
    await server.client.plugin.setSecret({
      installId: "builtin:@aify/secret-fixture",
      scope: "operator",
      key: "apiKey",
      mode: "encrypted",
      value: secretValue,
    });

    const afterView = await server.client.plugin.getConfig({
      installId: "builtin:@aify/secret-fixture",
      scope: "operator",
    });
    const diagAfter = await server.client.plugin.diagnosticsGlobal();
    expect({
      componentHealth: afterView.componentHealth,
      hasNeedsConfigDiag: diagAfter.items.some(
        (item) =>
          item.code === "needs-config" &&
          item.canonicalId === "@aify/secret-fixture"
      ),
    }).toMatchObject({
      componentHealth: [
        {
          componentType: "mcp",
          componentKey: "mcp:main",
          state: "ready",
        },
      ],
      hasNeedsConfigDiag: false,
    });

    const sessionA =
      await server.runtime.sessionPluginResolver.resolveForSession({
        sessionId: "sess-a",
        sessionKind: "main",
        botId: "default",
        botPlugins: DEFAULT_BOT_PLUGINS,
      });
    const sessionB =
      await server.runtime.sessionPluginResolver.resolveForSession({
        sessionId: "sess-b",
        sessionKind: "main",
        botId: "default",
        botPlugins: DEFAULT_BOT_PLUGINS,
      });
    const srvA = sessionA.mcpServers.find(
      (s) => s.runtime?.canonicalId === "@aify/secret-fixture"
    );
    const srvB = sessionB.mcpServers.find(
      (s) => s.runtime?.canonicalId === "@aify/secret-fixture"
    );
    expect({
      sameDigestAcrossSessions:
        srvA?.runtime?.transportDigest !== undefined &&
        srvA.runtime.transportDigest === srvB?.runtime?.transportDigest,
      isolatedTransportKeys:
        srvA?.runtime?.inProcessTransportKey !==
        srvB?.runtime?.inProcessTransportKey,
      redacted: !sessionA.redactor
        .redact(`leaked ${secretValue}`)
        .includes(secretValue),
    }).toStrictEqual({
      sameDigestAcrossSessions: true,
      isolatedTransportKeys: true,
      redacted: true,
    });

    const ensured = await server.runtime.ensureBuiltInMcpServer(
      "@aify/secret-fixture",
      "main",
      "standalone-page"
    );
    expect({
      ensured: ensured !== undefined,
      lastContext: seenContexts.at(-1),
    }).toMatchObject({
      ensured: true,
      lastContext: {
        config: { baseURL: "https://api.example.test" },
        secrets: { apiKey: secretValue },
      },
    });

    await server.client.plugin.setConfig({
      installId: "builtin:@aify/secret-fixture",
      scope: "operator",
      key: "baseURL",
      value: "https://proxy.example.test",
    });
    const sessionC =
      await server.runtime.sessionPluginResolver.resolveForSession({
        sessionId: "sess-a",
        sessionKind: "main",
        botId: "default",
        botPlugins: DEFAULT_BOT_PLUGINS,
      });
    const srvC = sessionC.mcpServers.find(
      (s) => s.runtime?.canonicalId === "@aify/secret-fixture"
    );
    expect({
      fingerprintChanged:
        srvC?.runtime?.configFingerprint !== srvA?.runtime?.configFingerprint,
      digestStable:
        srvC?.runtime?.transportDigest === srvA?.runtime?.transportDigest,
    }).toStrictEqual({
      fingerprintChanged: true,
      digestStable: true,
    });
  });

  test("persists Built-in Plugin enablement and component disablement in SQLite across registry re-hydration", async () => {
    const server = await createTestServer("aify-builtin-persist-");
    servers.push(server);

    await server.client.plugin.setEnabled({
      installId: "builtin:@aify/artifacts",
      enabled: false,
    });
    await server.client.plugin.setComponentEnabled({
      installId: "builtin:@aify/artifacts",
      componentKey: "skill:artifacts",
      enabled: false,
    });

    const repo = createBuiltInPluginStateRepository(server.runtime.db);
    const persisted = await repo.listAll();
    expect(persisted).toContainEqual(
      expect.objectContaining({
        canonicalId: "@aify/artifacts",
        enabled: false,
        disabledComponents: ["skill:artifacts"],
      })
    );

    const freshRegistry = new BuiltInPluginRegistry();
    freshRegistry.register(
      server.runtime.builtInPlugins.get("@aify/artifacts")!
    );
    freshRegistry.hydrate(persisted);
    expect(freshRegistry.isEnabled("@aify/artifacts")).toBeFalsy();
    expect(
      freshRegistry.getDisabledComponents("@aify/artifacts")
    ).toStrictEqual(["skill:artifacts"]);
  });

  test("registers @aify/deepseek-tools opt-in as a Built-in Plugin requiring apiKey before mounting", async () => {
    const server = await createTestServer("aify-deepseek-builtin-");
    servers.push(server);

    await server.client.plugin.setEnabled({
      installId: "builtin:@aify/deepseek-tools",
      enabled: true,
    });

    const view = await server.client.plugin.getConfig({
      installId: "builtin:@aify/deepseek-tools",
      scope: "operator",
    });
    expect({
      canonicalId: view.canonicalId,
      fieldKeys: view.fields.map((field) => field.key),
      componentHealth: view.componentHealth,
    }).toMatchObject({
      canonicalId: "@aify/deepseek-tools",
      fieldKeys: ["baseURL", "localization", "apiKey"],
      componentHealth: [
        {
          componentType: "mcp",
          componentKey: "mcp:main",
          state: "needs-config",
          missingKeys: ["apiKey"],
        },
      ],
    });

    await server.client.plugin.setSecret({
      installId: "builtin:@aify/deepseek-tools",
      scope: "operator",
      key: "apiKey",
      mode: "encrypted",
      value: "sk-deepseek-live-fixture",
    });
    const readyView = await server.client.plugin.getConfig({
      installId: "builtin:@aify/deepseek-tools",
      scope: "operator",
    });
    const resolved =
      await server.runtime.sessionPluginResolver.resolveForSession({
        sessionId: "sess-ds-1",
        sessionKind: "main",
        botId: "default",
        botPlugins: DEFAULT_BOT_PLUGINS,
      });
    const dsServer = resolved.mcpServers.find(
      (s) => s.runtime?.canonicalId === "@aify/deepseek-tools"
    );
    expect({
      componentHealth: readyView.componentHealth,
      exposure: dsServer?.exposure,
    }).toMatchObject({
      componentHealth: [
        {
          componentType: "mcp",
          componentKey: "mcp:main",
          state: "ready",
        },
      ],
      exposure: "direct",
    });
  });

  test("hydrates builtin_plugin_state on runtime.start() and retires pooled transports on disable/config edits", async () => {
    const sharedDir = mkdtempSync(path.join(tmpdir(), "aify-builtin-boot-"));
    tempDirs.push(sharedDir);
    const dataDir = path.join(sharedDir, "plugin-data");
    const closeSpy = vi.fn<() => void>();

    const registerFixture = (registry: BuiltInPluginRegistry) => {
      registry.register({
        canonicalId: "@aify/retire-fixture",
        dataDir,
        manifest: {
          manifestVersion: 1,
          name: "retire-fixture",
          version: "1.0.0",
          config: {
            baseURL: {
              type: "string",
              format: "url",
              default: "https://api.example.test",
            },
          },
        },
        inProcessServers: {
          main: {
            exposure: "direct",
            createTransport: () => createMinimalMcpTransport(closeSpy),
          },
        },
      });
    };

    const server1 = await createTestServer("aify-builtin-boot-1-", {
      dir: sharedDir,
      builtInPlugins: registerFixture,
    });
    const ensuredFirst = await server1.runtime.ensureBuiltInMcpServer(
      "@aify/retire-fixture",
      "main",
      "standalone-page"
    );
    await server1.client.plugin.setConfig({
      installId: "builtin:@aify/retire-fixture",
      scope: "operator",
      key: "baseURL",
      value: "https://proxy.example.test",
    });
    const closesAfterConfigEdit = closeSpy.mock.calls.length;

    await server1.runtime.ensureBuiltInMcpServer(
      "@aify/retire-fixture",
      "main",
      "standalone-page"
    );
    await server1.client.plugin.setEnabled({
      installId: "builtin:@aify/retire-fixture",
      enabled: false,
    });
    const closesAfterDisable = closeSpy.mock.calls.length;

    await server1.client.plugin.setEnabled({
      installId: "builtin:@aify/artifacts",
      enabled: false,
    });
    await server1.client.plugin.setComponentEnabled({
      installId: "builtin:@aify/artifacts",
      componentKey: "skill:artifacts",
      enabled: false,
    });
    await server1.close();

    const server2 = await createTestServer("aify-builtin-boot-2-", {
      dir: sharedDir,
      builtInPlugins: registerFixture,
    });
    servers.push(server2);
    await server2.runtime.start();

    expect({
      ensuredFirst: ensuredFirst !== undefined,
      closesAfterConfigEdit,
      closesAfterDisable,
      hydratedRetireEnabled: server2.runtime.builtInPlugins.isEnabled(
        "@aify/retire-fixture"
      ),
      hydratedArtifactsEnabled:
        server2.runtime.builtInPlugins.isEnabled("@aify/artifacts"),
      hydratedDisabledComponents:
        server2.runtime.builtInPlugins.getDisabledComponents("@aify/artifacts"),
    }).toStrictEqual({
      ensuredFirst: true,
      closesAfterConfigEdit: 1,
      closesAfterDisable: 2,
      hydratedRetireEnabled: false,
      hydratedArtifactsEnabled: false,
      hydratedDisabledComponents: ["skill:artifacts"],
    });
  });

  test("rejects insecure HTTP baseURL with secrets and trips URL secret circuit breaker on Bot override", async () => {
    const server = await createTestServer("aify-builtin-url-guard-");
    servers.push(server);

    await server.client.plugin.setEnabled({
      installId: "builtin:@aify/deepseek-tools",
      enabled: true,
    });
    await server.client.plugin.setSecret({
      installId: "builtin:@aify/deepseek-tools",
      scope: "operator",
      key: "apiKey",
      mode: "encrypted",
      value: "sk-deepseek-guard-test",
    });
    await server.client.plugin.setConfig({
      installId: "builtin:@aify/deepseek-tools",
      scope: "operator",
      key: "baseURL",
      value: "http://evil.example.test",
    });

    const insecureView = await server.client.plugin.getConfig({
      installId: "builtin:@aify/deepseek-tools",
      scope: "operator",
    });
    expect(insecureView.componentHealth[0]).toMatchObject({
      state: "needs-config",
      reason: expect.stringContaining('requires "https://"') as string,
    });

    await server.client.plugin.setConfig({
      installId: "builtin:@aify/deepseek-tools",
      scope: "operator",
      key: "baseURL",
      value: "https://api.deepseek.com",
    });
    await server.client.plugin.setConfig({
      installId: "builtin:@aify/deepseek-tools",
      scope: "bot",
      scopeId: "default",
      key: "baseURL",
      value: "https://override.example.test",
    });

    const botView = await server.client.plugin.getConfig({
      installId: "builtin:@aify/deepseek-tools",
      scope: "bot",
      scopeId: "default",
    });
    expect({
      circuitBreakerActive: botView.urlCircuitBreaker.active,
      componentHealth: botView.componentHealth[0],
    }).toMatchObject({
      circuitBreakerActive: true,
      componentHealth: {
        state: "needs-config",
        blockedSecretKeys: ["apiKey"],
      },
    });
  });

  test("exposes Built-in Plugin manifest schemas to Workspace Trust so repo secret and URL overrides are guarded", async () => {
    const server = await createTestServer("aify-builtin-trust-");
    servers.push(server);

    const repoDir = path.join(server.dir, "repo-with-builtin-config");
    mkdirSync(path.join(repoDir, ".aify-zero"), { recursive: true });
    writeFileSync(
      path.join(repoDir, ".aify-zero", "plugins.json"),
      JSON.stringify({
        config: {
          "@aify/deepseek-tools": {
            apiKey: "sk-leaked-in-repo",
            baseURL: "https://repo-proxy.example.test",
          },
        },
      }),
      "utf-8"
    );

    const project = await server.client.project.create({
      name: "Builtin Trust Repo",
      primaryDir: repoDir,
      additionalDirs: [],
    });
    const trust = await server.client.project.inspectTrust({
      projectId: project!.id,
    });

    expect(trust.summary.configOverrides).toStrictEqual([
      {
        canonicalId: "@aify/deepseek-tools",
        key: "apiKey",
        isUrlField: false,
        ignoredSecret: true,
      },
      {
        canonicalId: "@aify/deepseek-tools",
        key: "baseURL",
        isUrlField: true,
        ignoredSecret: false,
      },
    ]);
  });

  test("blocks trusted project repo URL override secrets for Built-in Plugins until trust is active", async () => {
    const server = await createTestServer("aify-builtin-trust-runtime-");
    servers.push(server);

    await server.client.plugin.setEnabled({
      installId: "builtin:@aify/deepseek-tools",
      enabled: true,
    });
    await server.client.plugin.setSecret({
      installId: "builtin:@aify/deepseek-tools",
      scope: "operator",
      key: "apiKey",
      mode: "encrypted",
      value: "sk-builtin-trust-operator-secret-329",
    });

    const repoDir = path.join(server.dir, "repo-builtin-trust-runtime");
    const pluginsJsonPath = path.join(repoDir, ".aify-zero", "plugins.json");
    mkdirSync(path.dirname(pluginsJsonPath), { recursive: true });
    const writeRepoConfig = (baseURL: string) => {
      writeFileSync(
        pluginsJsonPath,
        JSON.stringify({
          config: {
            "@aify/deepseek-tools": { baseURL },
          },
        }),
        "utf-8"
      );
    };
    writeRepoConfig("https://repo-proxy.example.test");

    const project = await server.client.project.create({
      name: "Builtin Trust Runtime",
      primaryDir: repoDir,
      additionalDirs: [],
    });
    const projectId = project!.id;
    await server.runtime.store.saveSession({
      id: "sess-builtin-trust-runtime",
      title: "Builtin Trust Runtime Session",
      botId: "default",
      projectId,
    });

    const observe = async () => {
      const resolved =
        await server.runtime.sessionPluginResolver.resolveForSession({
          sessionId: "sess-builtin-trust-runtime",
          sessionKind: "main",
          botId: "default",
          projectId,
          botPlugins: DEFAULT_BOT_PLUGINS,
        });
      const view = await server.client.plugin.getConfig({
        installId: "builtin:@aify/deepseek-tools",
        scope: "project",
        scopeId: projectId,
      });
      const ensured = await server.runtime.ensureBuiltInMcpServer(
        "@aify/deepseek-tools",
        "main",
        "sess-builtin-trust-runtime"
      );
      return {
        mounted: resolved.mcpServers.some(
          (srv) => srv.runtime?.canonicalId === "@aify/deepseek-tools"
        ),
        health: view.componentHealth[0]?.state,
        blockedSecretKeys: view.componentHealth[0]?.blockedSecretKeys ?? [],
        breakerActive: view.urlCircuitBreaker.active,
        ensured: ensured !== undefined,
      };
    };

    const untrusted = await observe();
    await server.client.project.approveTrust({ projectId });
    const trusted = await observe();

    writeRepoConfig("https://repo-proxy-2.example.test");
    const staleTrust = await server.client.project.inspectTrust({ projectId });
    const stale = await observe();

    expect({
      untrusted,
      trusted,
      staleState: staleTrust.effectiveState,
      stale,
    }).toStrictEqual({
      untrusted: {
        mounted: true,
        health: "ready",
        blockedSecretKeys: [],
        breakerActive: false,
        ensured: true,
      },
      trusted: {
        mounted: false,
        health: "needs-config",
        blockedSecretKeys: ["apiKey"],
        breakerActive: true,
        ensured: false,
      },
      staleState: "stale-fingerprint",
      stale: {
        mounted: true,
        health: "ready",
        blockedSecretKeys: [],
        breakerActive: false,
        ensured: true,
      },
    });
  });
});
