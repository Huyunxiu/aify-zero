import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { McpConnectionHandle, McpServerConfig } from "@workspace/agent";
import { afterEach, describe, expect, it } from "vitest";

import type {
  RegistryFetchFn,
  RuntimeProbePort,
} from "../src/plugin/registry/types";
import { createTestServer } from "./helpers";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function requestUrl(input: Parameters<RegistryFetchFn>[0]): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

function makeFakeMcpConnection(): {
  readonly connectedIds: string[];
  readonly createConnection: (server: McpServerConfig) => McpConnectionHandle;
} {
  const connectedIds: string[] = [];
  return {
    connectedIds,
    createConnection: (server) => {
      connectedIds.push(server.id);
      return {
        listTools: () => Promise.resolve([]),
        callTool: () =>
          Promise.resolve({
            content: [{ type: "text", text: "ok" }],
            isError: false,
          }),
        close: () => Promise.resolve(),
      };
    },
  };
}

function makeFixtureFetch(): RegistryFetchFn {
  const acmeIndex = {
    namespace: "@acme",
    items: [
      {
        name: "op-dep",
        kind: "skill",
        version: "1.0.0",
        files: {
          "SKILL.md":
            "---\nname: op-dep\ndescription: Operator-installed skill\n---\n# Op\n",
        },
      },
      {
        name: "leaf-d",
        kind: "plugin",
        versions: {
          "1.0.0": {
            manifest: { manifestVersion: 1, name: "leaf-d", version: "1.0.0" },
            files: {
              "skills/leaf-skill/SKILL.md":
                "---\nname: leaf-skill\ndescription: Leaf v1.0\n---\n# v1.0\n",
            },
          },
          "1.4.0": {
            manifest: {
              manifestVersion: 1,
              name: "leaf-d",
              version: "1.4.0",
              config: {
                api_token: { type: "string", secret: true, required: true },
              },
            },
            files: {
              "skills/leaf-skill/SKILL.md":
                "---\nname: leaf-skill\ndescription: Leaf v1.4\n---\n# v1.4\n",
            },
          },
          "2.0.0": {
            manifest: { manifestVersion: 1, name: "leaf-d", version: "2.0.0" },
            files: {
              "skills/leaf-skill/SKILL.md":
                "---\nname: leaf-skill\ndescription: Leaf v2.0\n---\n# v2.0\n",
            },
          },
        },
      },
      {
        name: "mid-b",
        kind: "plugin",
        version: "1.0.0",
        manifest: {
          manifestVersion: 1,
          name: "mid-b",
          version: "1.0.0",
          registryDependencies: { "@acme/leaf-d": "^1.0.0" },
          hooks: {
            PreToolUse: [
              { id: "guard-b", command: "node", args: ["./guard.js"] },
            ],
          },
        },
        files: {
          "guard.js": "console.log('{}');\n",
        },
      },
      {
        name: "mid-c",
        kind: "plugin",
        version: "1.0.0",
        manifest: {
          manifestVersion: 1,
          name: "mid-c",
          version: "1.0.0",
          registryDependencies: { "@acme/leaf-d": ">=1.2.0 <2.0.0" },
          mcp: {
            helper: {
              type: "streamable-http",
              url: "https://helper.acme.example/mcp",
            },
          },
        },
      },
      {
        name: "mid-v2",
        kind: "plugin",
        version: "1.0.0",
        manifest: {
          manifestVersion: 1,
          name: "mid-v2",
          version: "1.0.0",
          registryDependencies: { "@acme/leaf-d": "^2.0.0" },
        },
      },
      {
        name: "meta-pack",
        kind: "plugin",
        version: "1.0.0",
        manifest: {
          manifestVersion: 1,
          name: "meta-pack",
          version: "1.0.0",
          registryDependencies: {
            "@acme/mid-b": "^1.0.0",
            "@acme/mid-c": "^1.0.0",
            "@acme/op-dep": "^1.0.0",
          },
        },
      },
      {
        name: "other-root",
        kind: "plugin",
        version: "1.0.0",
        manifest: {
          manifestVersion: 1,
          name: "other-root",
          version: "1.0.0",
          registryDependencies: { "@acme/mid-b": "^1.0.0" },
        },
      },
      {
        name: "conflict-root",
        kind: "plugin",
        version: "1.0.0",
        manifest: {
          manifestVersion: 1,
          name: "conflict-root",
          version: "1.0.0",
          registryDependencies: {
            "@acme/mid-b": "^1.0.0",
            "@acme/mid-v2": "^1.0.0",
          },
        },
      },
      {
        name: "cyc-a",
        kind: "plugin",
        version: "1.0.0",
        manifest: {
          manifestVersion: 1,
          name: "cyc-a",
          version: "1.0.0",
          registryDependencies: { "@acme/cyc-b": "^1.0.0" },
        },
      },
      {
        name: "cyc-b",
        kind: "plugin",
        version: "1.0.0",
        manifest: {
          manifestVersion: 1,
          name: "cyc-b",
          version: "1.0.0",
          registryDependencies: { "@acme/cyc-c": "^1.0.0" },
        },
      },
      {
        name: "cyc-c",
        kind: "plugin",
        version: "1.0.0",
        manifest: {
          manifestVersion: 1,
          name: "cyc-c",
          version: "1.0.0",
          registryDependencies: { "@acme/cyc-a": "^1.0.0" },
        },
      },
      {
        name: "bad-hash",
        kind: "skill",
        version: "1.0.0",
        integrity: `dir-sha256:${"f".repeat(64)}`,
        files: {
          "SKILL.md":
            "---\nname: bad-hash\ndescription: Tampered\n---\n# Oops\n",
        },
      },
    ],
  };

  const mcpServer = {
    server: {
      name: "io.github.acme/tracker",
      title: "Acme Tracker MCP",
      description: "Tracker MCP server",
      version: "1.2.0",
      remotes: [
        {
          type: "streamable-http",
          url: "https://tracker.acme.example/mcp",
        },
      ],
    },
    _meta: {
      "io.modelcontextprotocol.registry/official": {
        status: "active",
        isLatest: true,
      },
    },
  };

  return (input) => {
    const url = requestUrl(input);
    if (url === "https://acme.example/registry.json") {
      return Promise.resolve(Response.json(acmeIndex));
    }
    if (
      url.startsWith("https://registry.modelcontextprotocol.io/v0.1/servers")
    ) {
      return Promise.resolve(Response.json({ servers: [mcpServer] }));
    }
    return Promise.resolve(
      Response.json({ error: "not found" }, { status: 404 })
    );
  };
}

const probeWithNode: RuntimeProbePort = {
  hasCommand: (cmd) => Promise.resolve(cmd === "node" || cmd === "npx"),
};

const offlineDisabledFetch: RegistryFetchFn = () =>
  Promise.reject(new Error("Network is disabled in offline restart test"));

describe("Plugin Registry & DAG Installer integration", () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("expands pure metapackage DAG, shares diamond dependencies, and cascades multi-level uninstall safely", async () => {
    const server = await createTestServer("aify-dag-int-", {
      registryFetch: makeFixtureFetch(),
      registryRuntimeProbe: probeWithNode,
      createMcpConnection: makeFakeMcpConnection().createConnection,
    });

    try {
      await server.runtime.start();
      await server.client.registry.create({
        namespace: "@acme",
        displayName: "Acme Store",
        adapterKind: "aify-json",
        url: "https://acme.example/registry.json",
      });

      const opDepInstall = await server.client.plugin.install({
        item: { canonicalId: "@acme/op-dep" },
      });

      const preview = await server.client.plugin.previewInstall({
        item: { canonicalId: "@acme/meta-pack" },
      });
      const afterPreviewList = await server.client.plugin.list();

      expect({
        opInstalledBy: opDepInstall.root.record.installedBy,
        rootCanonicalId: preview.rootCanonicalId,
        nodes: preview.nodes.map((n) => [
          n.canonicalId,
          n.action,
          n.installedBy,
        ]),
        skills: preview.aggregated.skills,
        mcpUrls: preview.aggregated.mcpServers.map((s) => s.url),
        hookIds: preview.aggregated.hooks.map((h) => h.id),
        requiredConfig: preview.aggregated.requiredConfigKeys,
        countAfterPreview: afterPreviewList.items.length,
      }).toStrictEqual({
        opInstalledBy: "operator",
        rootCanonicalId: "@acme/meta-pack",
        nodes: [
          ["@acme/leaf-d", "install", "dependency"],
          ["@acme/mid-b", "install", "dependency"],
          ["@acme/mid-c", "install", "dependency"],
          ["@acme/op-dep", "reuse", "operator"],
          ["@acme/meta-pack", "install", "operator"],
        ],
        skills: ["leaf-skill"],
        mcpUrls: ["https://helper.acme.example/mcp"],
        hookIds: ["guard-b"],
        requiredConfig: [{ canonicalId: "@acme/leaf-d", key: "api_token" }],
        countAfterPreview: 1,
      });

      const installed = await server.client.plugin.install({
        item: { canonicalId: "@acme/meta-pack" },
      });
      const allAfterInstall = await server.client.plugin.list();
      const byCanonical = new Map(
        allAfterInstall.items.map((i) => [i.record.canonicalId, i.record])
      );
      const leafRec = byCanonical.get("@acme/leaf-d")!;
      const midBRec = byCanonical.get("@acme/mid-b")!;
      const midCRec = byCanonical.get("@acme/mid-c")!;
      const opDepRec = byCanonical.get("@acme/op-dep")!;
      const metaRec = byCanonical.get("@acme/meta-pack")!;

      expect({
        installedCount: installed.installed.length,
        reusedIds: installed.reused.map((r) => r.canonicalId),
        leafVersion: leafRec.pin.version,
        leafInstalledBy: leafRec.installedBy,
        leafDependents: leafRec.dependents.toSorted(),
        opDepDependents: opDepRec.dependents,
      }).toStrictEqual({
        installedCount: 4,
        reusedIds: ["@acme/op-dep"],
        leafVersion: "1.4.0",
        leafInstalledBy: "dependency",
        leafDependents: [midBRec.installId, midCRec.installId].toSorted(),
        opDepDependents: [metaRec.installId],
      });

      // Directly uninstalling mid-b is blocked while meta-pack depends on it.
      await expect(
        server.client.plugin.uninstall({ installId: midBRec.installId })
      ).rejects.toThrow(/still required/i);

      // Install second root sharing mid-b, then verify shared cleanup preview.
      const otherInstall = await server.client.plugin.install({
        item: { canonicalId: "@acme/other-root" },
      });
      const previewWhileShared = await server.client.plugin.previewUninstall({
        installId: metaRec.installId,
      });
      await server.client.plugin.uninstall({
        installId: otherInstall.root.record.installId,
      });
      const fullPreview = await server.client.plugin.previewUninstall({
        installId: metaRec.installId,
      });
      const uninstallRes = await server.client.plugin.uninstall({
        installId: metaRec.installId,
        cleanupDependencyIds: [
          ...fullPreview.cleanupCandidates.map((c) => c.installId),
          opDepRec.installId,
        ],
      });
      const remainingList = await server.client.plugin.list();

      expect({
        sharedCandidates: previewWhileShared.cleanupCandidates.map(
          (c) => c.canonicalId
        ),
        fullCandidates: fullPreview.cleanupCandidates
          .map((c) => c.canonicalId)
          .toSorted(),
        deletedOpDep: uninstallRes.deletedIds.includes(opDepRec.installId),
        deletedCount: uninstallRes.deletedIds.length,
        remainingIds: remainingList.items.map((i) => i.record.canonicalId),
        remainingOpDepDependents: remainingList.items[0]?.record.dependents,
      }).toStrictEqual({
        sharedCandidates: ["@acme/mid-c"],
        fullCandidates: ["@acme/leaf-d", "@acme/mid-b", "@acme/mid-c"],
        deletedOpDep: false,
        deletedCount: 4,
        remainingIds: ["@acme/op-dep"],
        remainingOpDepDependents: [],
      });
    } finally {
      await server.close();
    }
  });

  it("blocks circular dependencies, version conflicts, floating pins, and integrity mismatches cleanly", async () => {
    const server = await createTestServer("aify-dag-err-", {
      registryFetch: makeFixtureFetch(),
      registryRuntimeProbe: probeWithNode,
      createMcpConnection: makeFakeMcpConnection().createConnection,
    });

    try {
      await server.runtime.start();
      await server.client.registry.create({
        namespace: "@acme",
        displayName: "Acme Store",
        adapterKind: "aify-json",
        url: "https://acme.example/registry.json",
      });

      await expect(
        server.client.plugin.install({ item: { canonicalId: "@acme/cyc-a" } })
      ).rejects.toThrow(/circular/i);
      await expect(
        server.client.plugin.install({
          item: { canonicalId: "@acme/conflict-root" },
        })
      ).rejects.toThrow(/conflict/i);
      await expect(
        server.client.plugin.install({
          item: { canonicalId: "@acme/leaf-d" },
          pin: { version: "@latest" },
        })
      ).rejects.toThrow(/immutable|floating/i);
      await expect(
        server.client.plugin.install({
          item: { canonicalId: "@acme/bad-hash" },
        })
      ).rejects.toThrow(/integrity/i);

      const afterFailures = await server.client.plugin.list();
      expect(afterFailures.items).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it("blocks incompatible version conflict against an already-installed dependency", async () => {
    const server = await createTestServer("aify-dag-installed-conflict-", {
      registryFetch: makeFixtureFetch(),
      registryRuntimeProbe: probeWithNode,
      createMcpConnection: makeFakeMcpConnection().createConnection,
    });

    try {
      await server.runtime.start();
      await server.client.registry.create({
        namespace: "@acme",
        displayName: "Acme Store",
        adapterKind: "aify-json",
        url: "https://acme.example/registry.json",
      });

      await server.client.plugin.install({
        item: { canonicalId: "@acme/leaf-d" },
        pin: { version: "1.4.0" },
      });
      await expect(
        server.client.plugin.install({ item: { canonicalId: "@acme/mid-v2" } })
      ).rejects.toThrow(/conflict/i);
    } finally {
      await server.close();
    }
  });

  it("loads installed standalone MCP Server and Skill 100% offline across server restart", async () => {
    const sharedDir = makeTempDir("aify-offline-restart-");
    const first = await createTestServer("aify-offline-1-", {
      dir: sharedDir,
      registryFetch: makeFixtureFetch(),
      registryRuntimeProbe: probeWithNode,
      createMcpConnection: makeFakeMcpConnection().createConnection,
    });

    let mcpInstallId = "";
    let skillInstallId = "";
    try {
      await first.runtime.start();
      await first.client.registry.update({
        sourceId: "preset:@mcp",
        enabled: true,
      });
      await first.client.registry.create({
        namespace: "@acme",
        displayName: "Acme Store",
        adapterKind: "aify-json",
        url: "https://acme.example/registry.json",
      });

      const mcpInstall = await first.client.plugin.install({
        item: { canonicalId: "@mcp/io.github.acme/tracker" },
        runtimeName: "acme-tracker",
      });
      mcpInstallId = mcpInstall.root.record.installId;

      const skillInstall = await first.client.plugin.install({
        item: { canonicalId: "@acme/op-dep" },
      });
      skillInstallId = skillInstall.root.record.installId;

      expect({
        mcpKind: mcpInstall.root.record.kind,
        mcpRuntimeName: mcpInstall.root.record.runtimeName,
        mcpExposure: mcpInstall.root.mcpServers[0]?.exposure,
        activeMcp: first.runtime.pluginService
          .getActiveMcpServers()
          .map((s) => ({
            name: s.name,
            autoApprove: s.autoApprove,
            exposure: s.exposure,
          })),
        skillKind: skillInstall.root.record.kind,
      }).toStrictEqual({
        mcpKind: "mcp-server",
        mcpRuntimeName: "acme-tracker",
        mcpExposure: "deferred",
        activeMcp: [
          { name: "acme-tracker", autoApprove: false, exposure: "deferred" },
        ],
        skillKind: "skill",
      });
    } finally {
      await first.close();
    }

    const second = await createTestServer("aify-offline-2-", {
      dir: sharedDir,
      registryFetch: offlineDisabledFetch,
      registryRuntimeProbe: probeWithNode,
      createMcpConnection: makeFakeMcpConnection().createConnection,
    });

    try {
      await second.runtime.start();
      const loadedMcp = await second.client.plugin.get({
        installId: mcpInstallId,
      });
      const loadedSkill = await second.client.plugin.get({
        installId: skillInstallId,
      });
      const activeSkills =
        await second.runtime.pluginService.skillSource.load();
      const revisionDir = second.runtime.paths.getPluginRevisionDir(
        mcpInstallId,
        loadedMcp.record.activeRevision
      );
      const existedBeforeUninstall = existsSync(revisionDir);
      await second.client.plugin.uninstall({ installId: mcpInstallId });

      expect({
        mcpStatus: loadedMcp.record.status,
        mcpRuntimeName: loadedMcp.mcpServers[0]?.runtimeName,
        skillStatus: loadedSkill.record.status,
        skillName: loadedSkill.skills[0]?.name,
        skillDiagnostics: loadedSkill.componentDiagnostics,
        skillInSource: activeSkills.some((s) => s.name === "op-dep"),
        existedBeforeUninstall,
        existsAfterUninstall: existsSync(revisionDir),
      }).toStrictEqual({
        mcpStatus: "active",
        mcpRuntimeName: "acme-tracker",
        skillStatus: "active",
        skillName: "op-dep",
        skillDiagnostics: [],
        skillInSource: true,
        existedBeforeUninstall: true,
        existsAfterUninstall: false,
      });
    } finally {
      await second.close();
    }
  });

  it("exercises registry CRUD, disabled preset gating, discover/resolve, and ad-hoc direct local installs via oRPC", async () => {
    const server = await createTestServer("aify-reg-rpc-", {
      registryFetch: makeFixtureFetch(),
      registryRuntimeProbe: probeWithNode,
      createMcpConnection: makeFakeMcpConnection().createConnection,
    });

    try {
      await server.runtime.start();

      // Default presets: @skills enabled, @mcp and @official disabled.
      const initialSources = await server.client.registry.list();
      expect(
        initialSources.items.map((s) => [s.namespace, s.enabled])
      ).toStrictEqual([
        ["@skills", true],
        ["@mcp", false],
        ["@official", false],
      ]);

      // Disabled @mcp preset cannot be discovered directly or installed from until enabled.
      await expect(
        server.client.registry.discover({ namespace: "@mcp" })
      ).rejects.toThrow(/disabled/i);
      await expect(
        server.client.plugin.install({
          item: { canonicalId: "@mcp/io.github.acme/tracker" },
        })
      ).rejects.toThrow(/disabled/i);

      // Custom source create -> discover -> resolve -> delete via composition root.
      const created = await server.client.registry.create({
        namespace: "@acme",
        displayName: "Acme Store",
        adapterKind: "aify-json",
        url: "https://acme.example/registry.json",
      });
      const discovered = await server.client.registry.discover({
        sourceId: created.sourceId,
      });
      const resolved = await server.client.registry.resolve({
        item: { canonicalId: "@acme/op-dep" },
      });
      const deleted = await server.client.registry.delete({
        sourceId: created.sourceId,
      });

      expect({
        discoveredCount: discovered.pages[0]?.items.length,
        resolvedCanonical: resolved.canonicalId,
        resolvedVersion: resolved.pin.version,
        deleted: deleted.deleted,
      }).toStrictEqual({
        discoveredCount: 12,
        resolvedCanonical: "@acme/op-dep",
        resolvedVersion: "1.0.0",
        deleted: true,
      });
    } finally {
      await server.close();
    }
  });
});
