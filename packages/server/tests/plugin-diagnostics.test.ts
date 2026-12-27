import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { McpConnectionHandle } from "@workspace/agent";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { afterEach, describe, expect, test } from "vitest";

import type { RegistryFetchFn } from "../src/plugin/registry/types";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const tempDirs: string[] = [];
const servers: TestServer[] = [];

async function makeTempDir(prefix = "aify-plugin-diag-"): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function track(server: TestServer): TestServer {
  servers.push(server);
  return server;
}

const placeholder = (ref: string): string => `\${${ref}}`;

function requestUrlOf(input: string | URL | Request): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

const diagRegistryFetch: RegistryFetchFn = (input) => {
  if (requestUrlOf(input) === "https://diag.example/registry.json") {
    return Promise.resolve(
      Response.json({
        items: [
          {
            name: "quarantine-me",
            kind: "plugin",
            latestVersion: "1.0.0",
            versions: {
              "1.0.0": {
                version: "1.0.0",
                files: {
                  "aify-plugin.json": JSON.stringify({
                    manifestVersion: 1,
                    name: "quarantine-me",
                    version: "1.0.0",
                    skills: "./skills",
                  }),
                  "skills/q/SKILL.md":
                    "---\nname: q\ndescription: q\n---\nbody",
                },
              },
            },
          },
        ],
      })
    );
  }
  return Promise.resolve(new Response("Not Found", { status: 404 }));
};

describe("dual-view, two-severity plugin diagnostics (global and contextual)", () => {
  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  test("global diagnostics reports neutral notices (shadowed, disambiguated) and alerts (name-conflict, quarantined, needs-config, circuit-open)", async () => {
    const skillHomeDir = await makeTempDir("aify-diag-home-");
    const pluginsDir = await makeTempDir("aify-diag-plugins-");

    // Global host skill that shadows a plugin skill of the same name.
    const hostSkillDir = path.join(
      skillHomeDir,
      ".aify-studio",
      "skills",
      "shared-override"
    );
    mkdirSync(hostSkillDir, { recursive: true });
    writeFileSync(
      path.join(hostSkillDir, "SKILL.md"),
      "---\nname: shared-override\ndescription: Host override\n---\nHost body\n"
    );

    const server = track(
      await createTestServer("aify-diag-global-", {
        skillHomeDir,
        registryFetch: diagRegistryFetch,
        createMcpConnection: (srv): McpConnectionHandle => ({
          listTools: () => {
            if (srv.name === "flaky") {
              return Promise.reject(
                new Error("ENOENT: deterministic spawn failure")
              );
            }
            return Promise.resolve([]);
          },
          callTool: () => Promise.resolve({ content: [] }),
          close: () => Promise.resolve(),
        }),
      })
    );

    // Configure one host MCP server named `collide` to trigger `name-conflict`.
    await server.runtime.settingsService.updateUserSettings({
      mcpServers: [
        {
          id: "host-collide",
          name: "collide",
          enabled: true,
          autoApprove: false,
          transport: {
            type: "http",
            url: "https://host.example/mcp",
            headers: {},
          },
        },
      ],
    });

    // Plugin A: defines `shared-override` (shadowed by host), `twin` (disambiguated),
    // and single MCP server `collide` (name-conflict).
    const pluginADir = path.join(pluginsDir, "alpha");
    mkdirSync(path.join(pluginADir, "skills", "shared-override"), {
      recursive: true,
    });
    mkdirSync(path.join(pluginADir, "skills", "twin"), { recursive: true });
    writeFileSync(
      path.join(pluginADir, "skills", "shared-override", "SKILL.md"),
      "---\nname: shared-override\ndescription: Plugin copy\n---\nPlugin body\n"
    );
    writeFileSync(
      path.join(pluginADir, "skills", "twin", "SKILL.md"),
      "---\nname: twin\ndescription: Twin from alpha\n---\nAlpha twin\n"
    );
    writeFileSync(
      path.join(pluginADir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "collide",
        version: "1.0.0",
        mcp: {
          collide: { type: "http", url: "https://plugin-collide.example/mcp" },
        },
      })
    );

    // Plugin B: also defines `twin` (disambiguated) and `flaky` MCP (circuit-open).
    const pluginBDir = path.join(pluginsDir, "beta");
    mkdirSync(path.join(pluginBDir, "skills", "twin"), { recursive: true });
    writeFileSync(
      path.join(pluginBDir, "skills", "twin", "SKILL.md"),
      "---\nname: twin\ndescription: Twin from beta\n---\nBeta twin\n"
    );
    writeFileSync(
      path.join(pluginBDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "flaky",
        version: "1.0.0",
        mcp: {
          flaky: { type: "http", url: "https://flaky.example/mcp" },
        },
      })
    );

    // Plugin C: defines an MCP server missing a required Managed Secret (`needs-config`).
    const pluginCDir = path.join(pluginsDir, "gamma");
    mkdirSync(pluginCDir, { recursive: true });
    writeFileSync(
      path.join(pluginCDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "gamma",
        version: "1.0.0",
        config: {
          SECRET_TOKEN: { type: "string", secret: true, required: true },
        },
        mcp: {
          needs: {
            type: "http",
            url: "https://needs.example/mcp",
            headers: {
              Authorization: `Bearer ${placeholder("secret.SECRET_TOKEN")}`,
            },
          },
        },
      })
    );

    await server.client.plugin.linkLocal({ path: pluginADir });
    await server.client.plugin.linkLocal({ path: pluginBDir });
    await server.client.plugin.linkLocal({ path: pluginCDir });

    // Install and tamper a managed plugin so global diagnostics sees `quarantined`.
    await server.runtime.registryService.createSource({
      namespace: "@diag",
      displayName: "Diag Store",
      adapterKind: "aify-json",
      url: "https://diag.example/registry.json",
      enabled: true,
    });
    const managed = await server.client.plugin.install({
      item: { canonicalId: "@diag/quarantine-me" },
      pin: { version: "1.0.0" },
    });
    const revDir = server.runtime.paths.getPluginRevisionDir(
      managed.root.record.installId,
      managed.root.record.activeRevision
    );
    await writeFile(path.join(revDir, "tamper.txt"), "bad", "utf-8");
    await server.client.plugin.verifyIntegrity({
      installId: managed.root.record.installId,
    });

    // Trip the `flaky` MCP server's circuit breaker (3 deterministic failures past retry window).
    const flakyServer = server.runtime.pluginService
      .getActiveMcpServers()
      .find((s) => s.name === "flaky")!;
    const realNow = Date.now;
    let fakeNow = realNow();
    Date.now = () => fakeNow;
    try {
      for (let i = 0; i < 3; i += 1) {
        const lease = await server.runtime.mcpHost.manager.acquire(flakyServer);
        lease.release();
        fakeNow += 65_000;
      }
    } finally {
      Date.now = realNow;
    }

    const report = await server.client.plugin.diagnosticsGlobal();
    const codes = new Set(report.items.map((item) => item.code));
    const shadowedItem = report.items.find(
      (i) => i.code === "shadowed" && i.componentKey === "skill:shared-override"
    );
    const quarantinedItem = report.items.find((i) => i.code === "quarantined");
    const circuitItem = report.items.find((i) => i.code === "circuit-open");

    expect({
      view: report.view,
      hasShadowed: codes.has("shadowed"),
      hasDisambiguated: codes.has("disambiguated"),
      hasNameConflict: codes.has("name-conflict"),
      hasQuarantined: codes.has("quarantined"),
      hasNeedsConfig: codes.has("needs-config"),
      hasCircuitOpen: codes.has("circuit-open"),
      shadowedSeverity: shadowedItem?.severity,
      shadowedAction: shadowedItem?.actions[0]?.kind,
      quarantinedAction: quarantinedItem?.actions[0]?.kind,
      circuitAction: circuitItem?.actions[0]?.kind,
      summaryConsistent:
        report.summary.total === report.summary.notices + report.summary.alerts,
    }).toStrictEqual({
      view: "global",
      hasShadowed: true,
      hasDisambiguated: true,
      hasNameConflict: true,
      hasQuarantined: true,
      hasNeedsConfig: true,
      hasCircuitOpen: true,
      shadowedSeverity: "notice",
      shadowedAction: "disable-local-override",
      quarantinedAction: "refetch-pin",
      circuitAction: "retry-mcp",
      summaryConsistent: true,
    });

    // Reloading `flaky` resets its circuit-open breaker even when transport config did not change (§6.6).
    const listedPlugins = await server.client.plugin.list();
    const flakyRecord = listedPlugins.items.find(
      (item) => item.record.canonicalId === "local/flaky"
    )!;
    await server.client.plugin.reload({
      installId: flakyRecord.record.installId,
    });

    // Disabling the colliding host MCP server clears the `name-conflict` alert (§6.2/§6.4).
    await server.runtime.settingsService.updateUserSettings({
      mcpServers: [
        {
          id: "host-collide",
          name: "collide",
          enabled: false,
          autoApprove: false,
          transport: {
            type: "http",
            url: "https://host.example/mcp",
            headers: {},
          },
        },
      ],
    });

    const afterRemediation = await server.client.plugin.diagnosticsGlobal();
    expect({
      hasCircuitOpenAfterReload: afterRemediation.items.some(
        (i) => i.code === "circuit-open"
      ),
      hasNameConflictAfterHostDisable: afterRemediation.items.some(
        (i) => i.code === "name-conflict"
      ),
    }).toStrictEqual({
      hasCircuitOpenAfterReload: false,
      hasNameConflictAfterHostDisable: false,
    });
  });

  test("contextual diagnostics isolates per-fingerprint circuit-open and URL-override needs-config across Bot, Project, and Session views", async () => {
    const pluginsDir = await makeTempDir("aify-ctx-plugins-");
    const projectADir = await makeTempDir("aify-ctx-proj-a-");
    const projectBDir = await makeTempDir("aify-ctx-proj-b-");

    const pluginDir = path.join(pluginsDir, "scoped-api");
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      path.join(pluginDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "scoped-api",
        version: "1.0.0",
        config: {
          ENDPOINT: {
            type: "string",
            format: "url",
            default: "https://good.example/mcp",
          },
          API_TOKEN: { type: "string", secret: true, required: true },
        },
        mcp: {
          "scoped-api": {
            type: "http",
            url: placeholder("config.ENDPOINT"),
            headers: {
              Authorization: `Bearer ${placeholder("secret.API_TOKEN")}`,
            },
          },
        },
      })
    );

    const server = track(
      await createTestServer("aify-diag-ctx-", {
        createMcpConnection: (srv): McpConnectionHandle => ({
          listTools: () => {
            if (
              srv.transport.type === "http" &&
              srv.transport.url.includes("broken.example")
            ) {
              return Promise.reject(
                new Error("ECONNREFUSED: deterministic bad endpoint")
              );
            }
            return Promise.resolve([
              { name: "ok", description: "OK", inputSchema: {} },
            ]);
          },
          callTool: () => Promise.resolve({ content: [] }),
          close: () => Promise.resolve(),
        }),
      })
    );

    const linked = await server.client.plugin.linkLocal({ path: pluginDir });
    const { installId, canonicalId } = linked.record;

    await server.client.plugin.setSecret({
      installId,
      scope: "operator",
      key: "API_TOKEN",
      mode: "encrypted",
      value: "operator-shared-secret",
    });

    const projectA = await server.runtime.projectRepo.create({
      id: "proj-a",
      name: "Project A",
      primaryDir: projectADir,
    });
    const projectB = await server.runtime.projectRepo.create({
      id: "proj-b",
      name: "Project B",
      primaryDir: projectBDir,
    });

    // Project A overrides ENDPOINT (URL circuit breaker blocks inherited secret until confirmed).
    await server.client.plugin.setConfig({
      installId,
      scope: "project",
      scopeId: projectA!.id,
      key: "ENDPOINT",
      value: "https://broken.example/mcp",
    });

    const projADiagBeforeConfirm =
      await server.client.plugin.diagnosticsContext({
        projectId: projectA!.id,
      });
    const urlBlockedItem = projADiagBeforeConfirm.items.find(
      (i) => i.code === "needs-config" && i.canonicalId === canonicalId
    );
    const confirmAction = urlBlockedItem?.actions.find(
      (a) => a.kind === "confirm-url-secret-inheritance"
    );
    expect({
      view: projADiagBeforeConfirm.view,
      hasNeedsConfig: urlBlockedItem !== undefined,
      hasConfirmUrlAction: confirmAction !== undefined,
    }).toStrictEqual({
      view: "project",
      hasNeedsConfig: true,
      hasConfirmUrlAction: true,
    });

    // Confirm URL secret inheritance on Project A, then trip Project A's fingerprint circuit breaker.
    await server.client.plugin.confirmUrlSecretInheritance({
      installId,
      scope: "project",
      scopeId: projectA!.id,
      urlFingerprint: confirmAction!.urlFingerprint!,
    });

    const resolvedA =
      await server.runtime.sessionPluginResolver.resolveForSession({
        sessionId: "sess-a",
        botId: DEFAULT_BOT_ID,
        botPlugins: { mode: "all", installIds: [], disabledInstallIds: [] },
        projectId: projectA!.id,
        sessionKind: "main",
      });
    const serverA = resolvedA.mcpServers.find(
      (s) => s.runtime?.origin !== "builtin"
    )!;
    const realNow = Date.now;
    let fakeNow = realNow();
    Date.now = () => fakeNow;
    try {
      for (let i = 0; i < 3; i += 1) {
        const lease = await server.runtime.mcpHost.manager.acquire(serverA);
        lease.release();
        fakeNow += 65_000;
      }
    } finally {
      Date.now = realNow;
    }

    // Create a real session attached to Project A and inspect Session contextual diagnostics.
    await server.runtime.store.saveSession({
      id: "sess-ctx-a",
      title: "Session A",
      botId: DEFAULT_BOT_ID,
      projectId: projectA!.id,
      metadata: {},
    });
    const sessionADiag = await server.client.plugin.diagnosticsContext({
      sessionId: "sess-ctx-a",
    });
    const projBDiag = await server.client.plugin.diagnosticsContext({
      projectId: projectB!.id,
    });

    expect({
      sessionAView: sessionADiag.view,
      sessionAHasCircuitOpen: sessionADiag.items.some(
        (i) => i.code === "circuit-open"
      ),
      projBHasCircuitOpen: projBDiag.items.some(
        (i) => i.code === "circuit-open"
      ),
      projBHasNeedsConfig: projBDiag.items.some(
        (i) => i.code === "needs-config"
      ),
    }).toStrictEqual({
      sessionAView: "session",
      sessionAHasCircuitOpen: true,
      projBHasCircuitOpen: false,
      projBHasNeedsConfig: false,
    });
  });
});
