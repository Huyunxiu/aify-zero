import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { AgentSession, createSessionAgent } from "@workspace/agent";
import type { AgentStore, McpConnectionHandle } from "@workspace/agent";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { afterEach, describe, expect, test } from "vitest";

import { stableHookKey } from "../src/plugin/hook-key";
import { computeDirectoryIntegrity } from "../src/plugin/registry/integrity";
import type { RegistryFetchFn } from "../src/plugin/registry/types";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const tempDirs: string[] = [];
const servers: TestServer[] = [];

async function makeTempDir(prefix = "aify-plugin-lifecycle-"): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function track(server: TestServer): TestServer {
  servers.push(server);
  return server;
}

const placeholder = (ref: string): string => `\${${ref}}`;

interface StoreReleaseSpec {
  readonly version: string;
  readonly manifest: Record<string, unknown>;
  readonly files?: Readonly<Record<string, string>>;
  readonly overrideIntegrity?: string;
}

interface StorePackageSpec {
  readonly name: string;
  readonly releases: readonly StoreReleaseSpec[];
}

function requestUrlOf(input: string | URL | Request): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

function buildReleaseFiles(
  pkgName: string,
  release: StoreReleaseSpec
): Record<string, string> {
  const manifestJson = JSON.stringify(
    {
      manifestVersion: 1,
      name: pkgName,
      version: release.version,
      ...release.manifest,
    },
    null,
    2
  );
  return {
    "aify-plugin.json": manifestJson,
    ...release.files,
  };
}

/**
 * Build an in-memory Aify `@store` static JSON Registry serving versioned
 * inline-file packages through an injectable `RegistryFetchFn`.
 */
function createInMemoryStoreFetch(
  packages: Readonly<Record<string, StorePackageSpec>>,
  options: { readonly failNetwork?: () => boolean } = {}
): {
  readonly fetch: RegistryFetchFn;
  readonly requestCount: () => number;
} {
  let requests = 0;

  const fetch: RegistryFetchFn = (input) => {
    requests += 1;
    if (options.failNetwork?.()) {
      return Promise.reject(
        new Error("Offline mode: remote registry fetch is blocked.")
      );
    }
    const url = requestUrlOf(input);

    if (url === "https://store.example/registry.json") {
      const items = Object.values(packages).map((pkg) => {
        const latest = pkg.releases.at(-1)!;
        const versions: Record<string, unknown> = {};
        for (const rel of pkg.releases) {
          const files = buildReleaseFiles(pkg.name, rel);
          versions[rel.version] = {
            version: rel.version,
            files,
            ...(rel.overrideIntegrity === undefined
              ? {}
              : { integrity: rel.overrideIntegrity }),
            ...(rel.manifest.registryDependencies === undefined
              ? {}
              : { registryDependencies: rel.manifest.registryDependencies }),
          };
        }
        return {
          name: pkg.name,
          kind: "plugin",
          description: `Package ${pkg.name}`,
          latestVersion: latest.version,
          versions,
        };
      });
      return Promise.resolve(Response.json({ items }));
    }

    return Promise.resolve(new Response("Not Found", { status: 404 }));
  };

  return { fetch, requestCount: () => requests };
}

async function addStoreRegistry(server: TestServer): Promise<void> {
  await server.runtime.registryService.createSource({
    namespace: "@store",
    displayName: "Test Store",
    adapterKind: "aify-json",
    url: "https://store.example/registry.json",
    enabled: true,
  });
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

describe("stableHookKey and per-component disabledComponents switches", () => {
  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  test("stableHookKey uses explicit hook:<id> or normalized (event, command, scriptPath) ignoring CLI flag tweaks and reordering", () => {
    const explicit = stableHookKey("PreToolUse", {
      id: "guard-1",
      command: "node",
      args: ["./guard.js", "--strict"],
    });
    expect(explicit).toBe("hook:guard-1");

    const anonA = stableHookKey(
      "PreToolUse",
      {
        command: "node",
        args: ["--no-warnings", "./scripts/check.mjs", "--verbose"],
      },
      "/tmp/plugins/id/rev-1"
    );
    const anonB = stableHookKey(
      "PreToolUse",
      {
        command: "node",
        args: ["/tmp/plugins/id/rev-2/scripts/check.mjs", "--quiet"],
      },
      "/tmp/plugins/id/rev-2"
    );
    const anonDifferentScript = stableHookKey(
      "PreToolUse",
      {
        command: "node",
        args: ["./scripts/other.mjs"],
      },
      "/tmp/plugins/id/rev-2"
    );

    expect({
      sameAcrossFlagsAndRev: anonA === anonB,
      changesOnScriptRename: anonA !== anonDifferentScript,
      prefix: anonA.startsWith("hook:PreToolUse:"),
    }).toStrictEqual({
      sameAcrossFlagsAndRev: true,
      changesOnScriptRename: true,
      prefix: true,
    });
  });

  test("setComponentEnabled and setAllHooksMuted enforce guard-hook confirmation and filter active hooks/skills/MCP", async () => {
    const server = track(await createTestServer("aify-comp-switch-"));
    const dir = await makeTempDir("aify-comp-plugin-");
    await writeFile(
      path.join(dir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "switch-pack",
        version: "1.0.0",
        skills: "./skills",
        mcp: {
          srv: { type: "http", url: "https://mcp.example/v1" },
        },
        hooks: {
          PreToolUse: [
            { command: "node", args: ["./anon.mjs"] },
            {
              id: "strict-guard",
              command: "node",
              args: ["./guard.mjs"],
              onError: "deny",
            },
          ],
        },
      }),
      "utf-8"
    );
    mkdirSync(path.join(dir, "skills", "helper"), { recursive: true });
    writeFileSync(
      path.join(dir, "skills", "helper", "SKILL.md"),
      "---\nname: helper\ndescription: Helper skill\n---\nBody\n"
    );

    const linked = await server.client.plugin.linkLocal({ path: dir });
    const { installId } = linked.record;
    const anonHook = linked.hooks.find((h) => h.id === undefined)!;
    const guardHook = linked.hooks.find((h) => h.id === "strict-guard")!;

    // Disabling fail-closed guard hook without explicit confirmation is rejected.
    await expect(
      server.client.plugin.setComponentEnabled({
        installId,
        componentKey: guardHook.hookKey,
        enabled: false,
      })
    ).rejects.toMatchObject({ code: "PLUGIN_GUARD_HOOK_CONFIRM_REQUIRED" });

    // Confirming allows disabling the guard hook.
    const afterGuardOff = await server.client.plugin.setComponentEnabled({
      installId,
      componentKey: guardHook.hookKey,
      enabled: false,
      confirmGuardHook: true,
    });
    expect(
      afterGuardOff.hooks.find((h) => h.hookKey === guardHook.hookKey)?.disabled
    ).toBeTruthy();

    // Disabling anonymous hook filters it from PluginService.getActiveHooks().
    await server.client.plugin.setComponentEnabled({
      installId,
      componentKey: anonHook.hookKey,
      enabled: false,
    });
    expect(server.runtime.pluginService.getActiveHooks()).toStrictEqual([]);

    // Unmute all hooks, then mute all requires guard confirmation again.
    await server.client.plugin.setAllHooksMuted({ installId, muted: false });
    await expect(
      server.client.plugin.setAllHooksMuted({ installId, muted: true })
    ).rejects.toMatchObject({ code: "PLUGIN_GUARD_HOOK_CONFIRM_REQUIRED" });

    const allMuted = await server.client.plugin.setAllHooksMuted({
      installId,
      muted: true,
      confirmGuardHook: true,
    });
    expect(allMuted.hooks.every((h) => h.disabled)).toBeTruthy();
  });
});

describe("atomic staging upgrade, security diff, lazy GC, offline rollback, and quarantine", () => {
  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  test("previewUpgrade builds full security diff, warns and preserves muted hook keys on rename, and aborts cleanly on staging failure", async () => {
    const store = createInMemoryStoreFetch({
      suite: {
        name: "suite",
        releases: [
          {
            version: "1.0.0",
            manifest: {
              config: {
                LEGACY_OPT: { type: "string", default: "v1" },
                API_KEY: { type: "string", secret: true },
              },
              mcp: {
                api: { type: "http", url: "https://api-v1.example/mcp" },
              },
              hooks: {
                PreToolUse: [{ command: "node", args: ["./old-hook.mjs"] }],
              },
            },
            files: {
              "old-hook.mjs": "process.stdout.write('{}');",
            },
          },
          {
            version: "2.0.0",
            manifest: {
              config: {
                API_KEY: { type: "string", secret: true, required: true },
                NEW_URL: { type: "string", format: "url", required: true },
              },
              mcp: {
                api: { type: "http", url: "https://api-v2.example/mcp" },
                local: { type: "stdio", command: "node", args: ["./srv.js"] },
              },
              hooks: {
                PreToolUse: [
                  {
                    command: "node",
                    args: ["./renamed-hook.mjs"],
                    onError: "deny",
                  },
                ],
              },
            },
            files: {
              "renamed-hook.mjs": "process.stdout.write('{}');",
              "srv.js": "",
            },
          },
          {
            version: "3.0.0",
            manifest: {
              minHostVersion: "99.0.0",
              mcp: {
                api: { type: "http", url: "https://api-v3.example/mcp" },
              },
            },
          },
        ],
      },
    });

    const server = track(
      await createTestServer("aify-upgrade-diff-", {
        registryFetch: store.fetch,
        hostVersion: "1.0.0",
      })
    );
    await addStoreRegistry(server);

    const installed = await server.client.plugin.install({
      item: { canonicalId: "@store/suite" },
      pin: { version: "1.0.0" },
    });
    const { installId } = installed.root.record;
    const oldHookKey = installed.root.hooks[0]!.hookKey;

    // Persist a v1 config value and mute the v1 anonymous hook.
    await server.client.plugin.setConfig({
      installId,
      scope: "operator",
      key: "LEGACY_OPT",
      value: "keep-me",
    });
    await server.client.plugin.setComponentEnabled({
      installId,
      componentKey: oldHookKey,
      enabled: false,
    });
    const dataFile = path.join(
      server.runtime.paths.getPluginDataDir(installId),
      "state.txt"
    );
    await writeFile(dataFile, "persisted-state", "utf-8");

    // 1. Failing staging upgrade (v3.0.0 minHostVersion too high) aborts without touching v1.0.0.
    await expect(
      server.client.plugin.upgrade({
        installId,
        pin: { version: "3.0.0" },
      })
    ).rejects.toMatchObject({ code: "PLUGIN_UNSUPPORTED_VERSION" });
    const afterFailedStage = await server.client.plugin.get({ installId });
    expect({
      version: afterFailedStage.record.pin.version,
      previousRevision: afterFailedStage.record.previousRevision,
    }).toStrictEqual({
      version: "1.0.0",
      previousRevision: null,
    });

    // 2. Preview v2.0.0 security diff.
    const preview = await server.client.plugin.previewUpgrade({
      installId,
      pin: { version: "2.0.0" },
    });
    expect({
      direction: preview.direction,
      canProceed: preview.canProceed,
      mcpChangeKinds: preview.diff.mcpChanges.map(
        (c) => `${c.serverKey}:${c.change}`
      ),
      mutedHookChangeCount: preview.diff.mutedHookKeyChanges.length,
      keptMuted: preview.diff.mutedHookKeyChanges[0]?.keptMutedByDefault,
      configChanges: preview.diff.configChanges.map(
        (c) => `${c.key}:${c.change}:${c.isSecret}`
      ),
    }).toStrictEqual({
      direction: "upgrade",
      canProceed: true,
      mcpChangeKinds: ["api:changed", "local:added"],
      mutedHookChangeCount: 1,
      keptMuted: true,
      configChanges: [
        "API_KEY:added-required:true",
        "LEGACY_OPT:deprecated:false",
        "NEW_URL:added-required:false",
      ],
    });

    // 3. Execute atomic upgrade to v2.0.0.
    const upgraded = await server.client.plugin.upgrade({
      installId,
      pin: { version: "2.0.0" },
    });
    const newHookKey = upgraded.root.hooks[0]!.hookKey;
    expect({
      version: upgraded.root.record.pin.version,
      prevVersion: upgraded.root.record.previousPin?.version,
      newHookKeyKeptMuted:
        upgraded.root.record.disabledComponents.includes(newHookKey),
      preservedMutedHookKeys: upgraded.preservedMutedHookKeys,
      dataSurvives: await readFile(dataFile, "utf-8"),
    }).toStrictEqual({
      version: "2.0.0",
      prevVersion: "1.0.0",
      newHookKeyKeptMuted: true,
      preservedMutedHookKeys: [newHookKey],
      dataSurvives: "persisted-state",
    });

    // Deprecated v1 config key is retained as deprecated and restored automatically on rollback.
    const cfgV2 = await server.client.plugin.getConfig({
      installId,
      scope: "operator",
    });
    const legacyFieldV2 = cfgV2.fields.find((f) => f.key === "LEGACY_OPT");
    expect({
      deprecated: legacyFieldV2?.deprecated,
      value: legacyFieldV2?.effectiveValue,
    }).toStrictEqual({ deprecated: true, value: "keep-me" });
  });

  test("trusted Project version ranges block incompatible upgrades and report affected projects", async () => {
    const store = createInMemoryStoreFetch({
      sdk: {
        name: "sdk",
        releases: [
          {
            version: "1.0.0",
            manifest: {
              mcp: { srv: { type: "http", url: "https://sdk.example/v1" } },
            },
          },
          {
            version: "2.0.0",
            manifest: {
              mcp: { srv: { type: "http", url: "https://sdk.example/v2" } },
            },
          },
        ],
      },
    });
    const server = track(
      await createTestServer("aify-upgrade-proj-range-", {
        registryFetch: store.fetch,
      })
    );
    await addStoreRegistry(server);

    const installed = await server.client.plugin.install({
      item: { canonicalId: "@store/sdk" },
      pin: { version: "1.0.0" },
    });

    const projectDir = await makeTempDir("aify-trusted-proj-");
    mkdirSync(path.join(projectDir, ".aify-zero"), { recursive: true });
    writeFileSync(
      path.join(projectDir, ".aify-zero", "plugins.json"),
      JSON.stringify({ items: [{ id: "@store/sdk", version: "^1.0.0" }] })
    );
    const project = await server.runtime.projectRepo.create({
      id: "proj-pinned",
      name: "Pinned Repo",
      primaryDir: projectDir,
    });
    await server.runtime.workspaceTrustService.approveTrust(project!.id);

    const preview = await server.client.plugin.previewUpgrade({
      installId: installed.root.record.installId,
      pin: { version: "2.0.0" },
    });
    expect({
      canProceed: preview.canProceed,
      affectedCount: preview.affectedTrustedProjects.length,
      compatible: preview.affectedTrustedProjects[0]?.compatible,
      declaredRange: preview.affectedTrustedProjects[0]?.declaredRange,
    }).toStrictEqual({
      canProceed: false,
      affectedCount: 1,
      compatible: false,
      declaredRange: "^1.0.0",
    });

    await expect(
      server.client.plugin.upgrade({
        installId: installed.root.record.installId,
        pin: { version: "2.0.0" },
      })
    ).rejects.toMatchObject({ code: "PLUGIN_PROJECT_RANGE_CONFLICT" });
  });

  test("Resource Lease held by an active AssemblyGeneration protects superseded revisions until the last lease releases", async () => {
    const store = createInMemoryStoreFetch({
      leased: {
        name: "leased",
        releases: [
          {
            version: "1.0.0",
            manifest: {
              skills: "./skills",
            },
            files: {
              "skills/ping/SKILL.md":
                "---\nname: ping\ndescription: v1\n---\nv1",
            },
          },
          {
            version: "2.0.0",
            manifest: {
              skills: "./skills",
            },
            files: {
              "skills/ping/SKILL.md":
                "---\nname: ping\ndescription: v2\n---\nv2",
            },
          },
          {
            version: "3.0.0",
            manifest: {
              skills: "./skills",
            },
            files: {
              "skills/ping/SKILL.md":
                "---\nname: ping\ndescription: v3\n---\nv3",
            },
          },
        ],
      },
    });
    const server = track(
      await createTestServer("aify-lease-gc-", {
        registryFetch: store.fetch,
      })
    );
    await configureTestModel(server);
    await addStoreRegistry(server);

    const v1 = await server.client.plugin.install({
      item: { canonicalId: "@store/leased" },
      pin: { version: "1.0.0" },
    });
    const { installId } = v1.root.record;
    const rev1 = v1.root.record.activeRevision;
    const rev1Dir = server.runtime.paths.getPluginRevisionDir(installId, rev1);

    // Assemble a real session Agent on v1.0.0 and take an extra Subagent/Task lease.
    const modelRef = { providerId: "test-provider", modelId: "m1" };
    const host = await server.runtime.resolveSessionHost({
      sessionId: "sess-lease-1",
      botId: DEFAULT_BOT_ID,
      model: modelRef,
    });
    const agent = await createSessionAgent({
      ...host,
      sessionId: "sess-lease-1",
      approvalPolicy: "edit",
      model: { ref: modelRef },
      store: {} as unknown as AgentStore,
      session: new AgentSession({ turns: [] }),
      subagentFactory: () => ({}) as never,
    });
    const childLease = agent.retain();

    expect(
      server.runtime.pluginRevisionLeases.activeLeaseCount(installId, rev1)
    ).toBe(1);

    // Upgrade v1 -> v2 (v1 moves to previousRevision), then v2 -> v3 (v1 is displaced!).
    await server.client.plugin.upgrade({
      installId,
      pin: { version: "2.0.0" },
    });
    const v3 = await server.client.plugin.upgrade({
      installId,
      pin: { version: "3.0.0" },
    });

    expect({
      rev1Deferred: v3.scheduledGcRevisions.some(
        (r) => r.revision === rev1 && r.deferred
      ),
      rev1StillOnDiskWhileRunning: existsSync(rev1Dir),
    }).toStrictEqual({
      rev1Deferred: true,
      rev1StillOnDiskWhileRunning: true,
    });

    // Primary run retires, but childLease still holds the AssemblyGeneration alive.
    await agent.dispose();
    expect(existsSync(rev1Dir)).toBeTruthy();

    // Last ResourceLease releases -> AssemblyGeneration disposes -> lazy GC deletes rev1!
    await childLease.release();
    expect({
      rev1DeletedAfterRelease: !existsSync(rev1Dir),
      activeCountZero:
        server.runtime.pluginRevisionLeases.activeLeaseCount(
          installId,
          rev1
        ) === 0,
      v3StillOnDisk: existsSync(
        server.runtime.paths.getPluginRevisionDir(
          installId,
          v3.root.record.activeRevision
        )
      ),
      v2PreviousStillOnDisk: existsSync(
        server.runtime.paths.getPluginRevisionDir(
          installId,
          v3.root.record.previousRevision!
        )
      ),
    }).toStrictEqual({
      rev1DeletedAfterRelease: true,
      activeCountZero: true,
      v3StillOnDisk: true,
      v2PreviousStillOnDisk: true,
    });
  });

  test("repairs the active slot without replacing a previous slot held by an AssemblyGeneration", async () => {
    const store = createInMemoryStoreFetch({
      held: {
        name: "held",
        releases: [
          {
            version: "1.0.0",
            manifest: { skills: "./skills" },
            files: {
              "skills/held/SKILL.md":
                "---\nname: held\ndescription: v1\n---\nv1",
            },
          },
          {
            version: "2.0.0",
            manifest: { skills: "./skills" },
            files: {
              "skills/held/SKILL.md":
                "---\nname: held\ndescription: v2\n---\nv2",
            },
          },
        ],
      },
    });
    const server = track(
      await createTestServer("aify-repair-previous-", {
        registryFetch: store.fetch,
      })
    );
    await configureTestModel(server);
    await addStoreRegistry(server);
    const first = await server.client.plugin.install({
      item: { canonicalId: "@store/held" },
      pin: { version: "1.0.0" },
    });
    const { installId } = first.root.record;
    const previousRevision = first.root.record.activeRevision;
    const previousDir = server.runtime.paths.getPluginRevisionDir(
      installId,
      previousRevision
    );
    const modelRef = { providerId: "test-provider", modelId: "m1" };
    const host = await server.runtime.resolveSessionHost({
      sessionId: "repair-previous",
      botId: DEFAULT_BOT_ID,
      model: modelRef,
    });
    const agent = await createSessionAgent({
      ...host,
      sessionId: "repair-previous",
      approvalPolicy: "edit",
      model: { ref: modelRef },
      store: {} as unknown as AgentStore,
      session: new AgentSession({ turns: [] }),
      subagentFactory: () => ({}) as never,
    });
    const previousLease = agent.retain();

    const active = await server.client.plugin.upgrade({
      installId,
      pin: { version: "2.0.0" },
    });
    const activeDir = server.runtime.paths.getPluginRevisionDir(
      installId,
      active.root.record.activeRevision
    );
    await writeFile(
      path.join(activeDir, "aify-plugin.json"),
      JSON.stringify({ manifestVersion: 1, name: "held", version: "tampered" }),
      "utf-8"
    );
    const quarantined = await server.client.plugin.verifyIntegrity({
      installId,
    });
    const repaired = await server.client.plugin.repairFromPin({ installId });
    const repairedDir = server.runtime.paths.getPluginRevisionDir(
      installId,
      repaired.record.activeRevision
    );
    expect({
      status: quarantined.status,
      repairedStatus: repaired.record.status,
      previousRetained: repaired.record.previousRevision === previousRevision,
      previousExists: existsSync(previousDir),
      repairedVerified:
        computeDirectoryIntegrity(repairedDir) ===
        repaired.record.pin.integrity,
    }).toStrictEqual({
      status: "quarantined",
      repairedStatus: "active",
      previousRetained: true,
      previousExists: true,
      repairedVerified: true,
    });

    await agent.dispose();
    await previousLease.release();
    expect(existsSync(previousDir)).toBeTruthy();
  });

  test("co-stages dependency upgrades, supports offline two-slot coordinated rollback, blocks rollback when another plugin pins newer dep, and restores deprecated config", async () => {
    let offline = false;
    const store = createInMemoryStoreFetch(
      {
        dep: {
          name: "dep",
          releases: [
            {
              version: "1.0.0",
              manifest: {
                skills: "./skills",
              },
              files: {
                "skills/dep/SKILL.md":
                  "---\nname: dep\ndescription: dep v1\n---\nv1",
              },
            },
            {
              version: "2.0.0",
              manifest: {
                skills: "./skills",
              },
              files: {
                "skills/dep/SKILL.md":
                  "---\nname: dep\ndescription: dep v2\n---\nv2",
              },
            },
          ],
        },
        app: {
          name: "app",
          releases: [
            {
              version: "1.0.0",
              manifest: {
                registryDependencies: { "@store/dep": "^1.0.0" },
                config: {
                  OLD_FLAG: { type: "string", default: "def" },
                },
                skills: "./skills",
              },
              files: {
                "skills/app/SKILL.md":
                  "---\nname: app\ndescription: app v1\n---\nv1",
              },
            },
            {
              version: "2.0.0",
              manifest: {
                registryDependencies: { "@store/dep": "^2.0.0" },
                config: {},
                skills: "./skills",
              },
              files: {
                "skills/app/SKILL.md":
                  "---\nname: app\ndescription: app v2\n---\nv2",
              },
            },
          ],
        },
        pinner: {
          name: "pinner",
          releases: [
            {
              version: "1.0.0",
              manifest: {
                registryDependencies: { "@store/dep": "^2.0.0" },
                skills: "./skills",
              },
              files: {
                "skills/pinner/SKILL.md":
                  "---\nname: pinner\ndescription: pins dep v2\n---\nv1",
              },
            },
          ],
        },
      },
      { failNetwork: () => offline }
    );

    const server = track(
      await createTestServer("aify-rollback-deps-", {
        registryFetch: store.fetch,
      })
    );
    await addStoreRegistry(server);

    const appV1 = await server.client.plugin.install({
      item: { canonicalId: "@store/app" },
      pin: { version: "1.0.0" },
    });
    const appId = appV1.root.record.installId;
    await server.client.plugin.setConfig({
      installId: appId,
      scope: "operator",
      key: "OLD_FLAG",
      value: "custom-v1-value",
    });

    // Upgrade app v1 -> v2 co-stages dep v1 -> v2 atomically.
    const appV2 = await server.client.plugin.upgrade({
      installId: appId,
      pin: { version: "2.0.0" },
    });
    expect(
      appV2.upgraded
        .map((o) => `${o.record.canonicalId}@${o.record.pin.version}`)
        .toSorted()
    ).toStrictEqual(["@store/app@2.0.0", "@store/dep@2.0.0"]);

    // Cut network completely: rollback preview and execution must stay 100% offline.
    offline = true;
    const reqsBeforeOffline = store.requestCount();

    const rbPreview = await server.client.plugin.previewRollback({
      installId: appId,
    });
    expect({
      canRollback: rbPreview.canRollback,
      targetVersion: rbPreview.targetPin?.version,
      coordinatedDeps: rbPreview.coordinatedDependencies.map(
        (d) => `${d.canonicalId}->${d.targetPin.version}`
      ),
      restoredKeys: rbPreview.restoredDeprecatedConfigKeys,
      zeroNetworkCalls: store.requestCount() === reqsBeforeOffline,
    }).toStrictEqual({
      canRollback: true,
      targetVersion: "1.0.0",
      coordinatedDeps: ["@store/dep->1.0.0"],
      restoredKeys: ["OLD_FLAG"],
      zeroNetworkCalls: true,
    });

    const rbResult = await server.client.plugin.rollback({ installId: appId });
    const restoredCfg = await server.client.plugin.getConfig({
      installId: appId,
      scope: "operator",
    });
    const oldFlag = restoredCfg.fields.find((f) => f.key === "OLD_FLAG");
    expect({
      rolledBack: rbResult.rolledBack
        .map((o) => `${o.record.canonicalId}@${o.record.pin.version}`)
        .toSorted(),
      oldFlagDeprecated: oldFlag?.deprecated,
      oldFlagValue: oldFlag?.effectiveValue,
      zeroNetworkCalls: store.requestCount() === reqsBeforeOffline,
    }).toStrictEqual({
      rolledBack: ["@store/app@1.0.0", "@store/dep@1.0.0"],
      oldFlagDeprecated: false,
      oldFlagValue: "custom-v1-value",
      zeroNetworkCalls: true,
    });

    // Swap back to v2 offline, then install `@store/pinner` pinning `@store/dep ^2.0.0`.
    await server.client.plugin.rollback({ installId: appId });
    offline = false;
    await server.client.plugin.install({
      item: { canonicalId: "@store/pinner" },
      pin: { version: "1.0.0" },
    });

    // Now rolling back `@store/app` must be blocked and explicitly name `@store/pinner`.
    offline = true;
    const blockedPreview = await server.client.plugin.previewRollback({
      installId: appId,
    });
    expect({
      canRollback: blockedPreview.canRollback,
      blockingPlugins: blockedPreview.blockers.flatMap(
        (b) => b.blockingPlugins
      ),
    }).toStrictEqual({
      canRollback: false,
      blockingPlugins: ["@store/pinner"],
    });
    await expect(
      server.client.plugin.rollback({ installId: appId })
    ).rejects.toMatchObject({ code: "PLUGIN_ROLLBACK_BLOCKED" });
  });

  test("tampering triggers quarantined isolation on reload, hook first-launch, and stdio MCP first-launch, and recovers via repairFromPin or rollback", async () => {
    const store = createInMemoryStoreFetch({
      guarded: {
        name: "guarded",
        releases: [
          {
            version: "1.0.0",
            manifest: {
              config: {
                TOKEN: { type: "string", secret: true },
              },
              skills: "./skills",
              mcp: {
                cli: {
                  type: "stdio",
                  command: process.execPath,
                  args: [`${placeholder("PLUGIN_ROOT")}/mcp.cjs`],
                },
              },
              hooks: {
                PreToolUse: [
                  {
                    id: "g1",
                    command: process.execPath,
                    args: [`${placeholder("PLUGIN_ROOT")}/hook.cjs`],
                    onError: "deny",
                  },
                ],
              },
            },
            files: {
              "skills/safe/SKILL.md":
                "---\nname: safe\ndescription: safe skill\n---\nv1",
              "mcp.cjs": "console.log('v1');",
              "hook.cjs": "process.stdout.write('{}');",
            },
          },
          {
            version: "2.0.0",
            manifest: {
              config: {
                TOKEN: { type: "string", secret: true },
              },
              skills: "./skills",
              mcp: {
                cli: {
                  type: "stdio",
                  command: process.execPath,
                  args: [`${placeholder("PLUGIN_ROOT")}/mcp.cjs`],
                },
              },
              hooks: {
                PreToolUse: [
                  {
                    id: "g1",
                    command: process.execPath,
                    args: [`${placeholder("PLUGIN_ROOT")}/hook.cjs`],
                    onError: "deny",
                  },
                ],
              },
            },
            files: {
              "skills/safe/SKILL.md":
                "---\nname: safe\ndescription: safe skill\n---\nv2",
              "mcp.cjs": "console.log('v2');",
              "hook.cjs": "process.stdout.write('{}');",
            },
          },
        ],
      },
    });

    let mcpListToolsCalls = 0;
    const server = track(
      await createTestServer("aify-quarantine-", {
        registryFetch: store.fetch,
        createMcpConnection: (): McpConnectionHandle => ({
          listTools: () => {
            mcpListToolsCalls += 1;
            return Promise.resolve([
              { name: "ping", description: "Ping", inputSchema: {} },
            ]);
          },
          callTool: () => Promise.resolve({ content: [] }),
          close: () => Promise.resolve(),
        }),
      })
    );
    await configureTestModel(server);
    await addStoreRegistry(server);

    const v1 = await server.client.plugin.install({
      item: { canonicalId: "@store/guarded" },
      pin: { version: "1.0.0" },
    });
    const { installId } = v1.root.record;

    // Store a Managed Secret and PLUGIN_DATA to verify quarantine preserves both.
    await server.client.plugin.setSecret({
      installId,
      scope: "operator",
      key: "TOKEN",
      mode: "encrypted",
      value: "secret-preserved-across-quarantine",
    });
    const dataPath = path.join(
      server.runtime.paths.getPluginDataDir(installId),
      "keep.txt"
    );
    await writeFile(dataPath, "intact-data", "utf-8");

    // 1. Tamper AFTER startup/install, BEFORE first local stdio MCP launch!
    const rev1Dir = server.runtime.paths.getPluginRevisionDir(
      installId,
      v1.root.record.activeRevision
    );
    await writeFile(path.join(rev1Dir, "mcp.cjs"), "TAMPERED!", "utf-8");

    const activeMcpBefore =
      server.runtime.pluginService.getActiveMcpServers()[0]!;
    const lease = await server.runtime.mcpHost.manager.acquire(activeMcpBefore);
    lease.release();

    const afterMcpTamper = await server.client.plugin.get({ installId });
    const secretAfterQuarantine = await server.client.plugin.getConfig({
      installId,
      scope: "operator",
    });
    expect({
      mcpListToolsNeverRan: mcpListToolsCalls === 0,
      leaseFailed: lease.status !== "ready",
      status: afterMcpTamper.record.status,
      activeMcpCleared:
        server.runtime.pluginService.getActiveMcpServers().length === 0,
      secretPreserved: secretAfterQuarantine.fields.find(
        (f) => f.key === "TOKEN"
      )?.secretStatus?.configured,
      dataPreserved: await readFile(dataPath, "utf-8"),
    }).toStrictEqual({
      mcpListToolsNeverRan: true,
      leaseFailed: true,
      status: "quarantined",
      activeMcpCleared: true,
      secretPreserved: true,
      dataPreserved: "intact-data",
    });

    // 2. Recover via repairFromPin (re-fetches original v1.0.0 pin and verifies integrity).
    const repaired = await server.client.plugin.repairFromPin({ installId });
    expect({
      status: repaired.record.status,
      integrityMatches:
        computeDirectoryIntegrity(rev1Dir) === repaired.record.pin.integrity,
      skillsRestored: repaired.skills.length,
    }).toStrictEqual({
      status: "active",
      integrityMatches: true,
      skillsRestored: 1,
    });

    // 3. Tamper BEFORE first Plugin Hook launch -> hook gate blocks & quarantines!
    const modelRef = { providerId: "test-provider", modelId: "m1" };
    const host = await server.runtime.resolveSessionHost({
      sessionId: "sess-hook-tamper",
      botId: DEFAULT_BOT_ID,
      model: modelRef,
    });
    const agent = await createSessionAgent({
      ...host,
      sessionId: "sess-hook-tamper",
      approvalPolicy: "edit",
      model: { ref: modelRef },
      store: {} as unknown as AgentStore,
      session: new AgentSession({ turns: [] }),
      subagentFactory: () => ({}) as never,
    });
    await writeFile(path.join(rev1Dir, "hook.cjs"), "EVIL_TAMPER!", "utf-8");

    const pre = await agent.hooks.emitAsyncHooks(
      "pre_tool_call",
      {
        sessionId: "sess-hook-tamper",
        turnId: "t1",
        stepId: "s1",
        toolCallId: "c1",
        toolName: "bash",
        input: { command: "echo hi" },
        messages: [],
      },
      agent.extensionApi
    );
    await agent.dispose();

    const afterHookTamper = await server.client.plugin.get({ installId });
    expect({
      hookDenied: pre[0]?.decision === "deny",
      status: afterHookTamper.record.status,
    }).toStrictEqual({
      hookDenied: true,
      status: "quarantined",
    });

    // 4. Repair, upgrade to v2.0.0, tamper v2.0.0, verify reload quarantines, then recover offline via rollback!
    await server.client.plugin.repairFromPin({ installId });
    const v2 = await server.client.plugin.upgrade({
      installId,
      pin: { version: "2.0.0" },
    });
    const rev2Dir = server.runtime.paths.getPluginRevisionDir(
      installId,
      v2.root.record.activeRevision
    );
    await writeFile(path.join(rev2Dir, "mcp.cjs"), "CORRUPT_V2!", "utf-8");

    const afterReload = await server.client.plugin.reload({ installId });
    expect(afterReload.record.status).toBe("quarantined");

    const rolledBack = await server.client.plugin.rollback({ installId });
    expect({
      status: rolledBack.root.record.status,
      version: rolledBack.root.record.pin.version,
    }).toStrictEqual({
      status: "active",
      version: "1.0.0",
    });
  });

  test("startup sweeps orphan revisions and quarantines offline-tampered active revisions; historical downgrade and repair mismatch behave safely", async () => {
    let serveTamperedV1 = false;
    const storeFetch: RegistryFetchFn = (input) => {
      const url = requestUrlOf(input);
      if (url === "https://store.example/registry.json") {
        return Promise.resolve(
          Response.json({
            items: [
              {
                name: "hist",
                kind: "plugin",
                latestVersion: "3.0.0",
                versions: {
                  "1.0.0": {
                    version: "1.0.0",
                    files: {
                      "aify-plugin.json": JSON.stringify({
                        manifestVersion: 1,
                        name: "hist",
                        version: "1.0.0",
                        skills: "./skills",
                      }),
                      "skills/s/SKILL.md": serveTamperedV1
                        ? "---\nname: s\ndescription: tampered upstream\n---\nevil"
                        : "---\nname: s\ndescription: v1\n---\nv1",
                    },
                  },
                  "2.0.0": {
                    version: "2.0.0",
                    files: {
                      "aify-plugin.json": JSON.stringify({
                        manifestVersion: 1,
                        name: "hist",
                        version: "2.0.0",
                        skills: "./skills",
                      }),
                      "skills/s/SKILL.md":
                        "---\nname: s\ndescription: v2\n---\nv2",
                    },
                  },
                  "3.0.0": {
                    version: "3.0.0",
                    files: {
                      "aify-plugin.json": JSON.stringify({
                        manifestVersion: 1,
                        name: "hist",
                        version: "3.0.0",
                        skills: "./skills",
                      }),
                      "skills/s/SKILL.md":
                        "---\nname: s\ndescription: v3\n---\nv3",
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

    const sharedDir = await makeTempDir("aify-restart-sweep-");
    const server1 = await createTestServer("aify-restart-1-", {
      dir: sharedDir,
      registryFetch: storeFetch,
    });
    try {
      await addStoreRegistry(server1);
      const v1 = await server1.client.plugin.install({
        item: { canonicalId: "@store/hist" },
        pin: { version: "1.0.0" },
      });
      const { installId } = v1.root.record;

      // Upgrade v1 -> v2 -> v3 so v1 is evicted from disk.
      await server1.client.plugin.upgrade({
        installId,
        pin: { version: "2.0.0" },
      });
      const v3 = await server1.client.plugin.upgrade({
        installId,
        pin: { version: "3.0.0" },
      });

      // Historical downgrade to v1.0.0 (no longer on disk) runs as explicit versioned install,
      // shifting v3.0.0 into previousRevision.
      const downgraded = await server1.client.plugin.upgrade({
        installId,
        pin: { version: "1.0.0" },
      });
      expect({
        direction: downgraded.direction,
        activeVersion: downgraded.root.record.pin.version,
        previousVersion: downgraded.root.record.previousPin?.version,
        previousRevisionMatchesV3:
          downgraded.root.record.previousRevision ===
          v3.root.record.activeRevision,
      }).toStrictEqual({
        direction: "downgrade",
        activeVersion: "1.0.0",
        previousVersion: "3.0.0",
        previousRevisionMatchesV3: true,
      });

      // Plant an orphan revision folder + leftover staging folder, and tamper active v1 on disk.
      const orphanDir = server1.runtime.paths.getPluginRevisionDir(
        installId,
        "rev-orphan-old"
      );
      const stagingLeftover = path.join(
        server1.runtime.paths.getPluginStagingRootDir(),
        "stale-crash-dir"
      );
      mkdirSync(orphanDir, { recursive: true });
      mkdirSync(stagingLeftover, { recursive: true });
      const activeDir = server1.runtime.paths.getPluginRevisionDir(
        installId,
        downgraded.root.record.activeRevision
      );
      await writeFile(path.join(activeDir, "corrupt.txt"), "bad", "utf-8");

      await server1.close();

      // Restart fresh server on the same data directory.
      const server2 = track(
        await createTestServer("aify-restart-2-", {
          dir: sharedDir,
          registryFetch: storeFetch,
        })
      );
      await server2.runtime.pluginService.start();

      const afterRestart = await server2.client.plugin.get({ installId });
      expect({
        statusAfterRestart: afterRestart.record.status,
        orphanSwept: !existsSync(orphanDir),
        stagingSwept: !existsSync(stagingLeftover),
        previousSlotKept: existsSync(
          server2.runtime.paths.getPluginRevisionDir(
            installId,
            afterRestart.record.previousRevision!
          )
        ),
      }).toStrictEqual({
        statusAfterRestart: "quarantined",
        orphanSwept: true,
        stagingSwept: true,
        previousSlotKept: true,
      });

      // If upstream now serves mismatched bytes (past index cache), repairFromPin rejects and keeps plugin quarantined.
      serveTamperedV1 = true;
      await rm(server2.runtime.paths.getRegistryCacheDir(), {
        recursive: true,
        force: true,
      });
      await expect(
        server2.client.plugin.repairFromPin({ installId })
      ).rejects.toMatchObject({ code: "PLUGIN_INTEGRITY_MISMATCH" });
      const stillQuarantined = await server2.client.plugin.get({ installId });
      expect(stillQuarantined.record.status).toBe("quarantined");

      // Upgrading a quarantined plugin keeps its healthy previousRevision intact instead of demoting the corrupted slot.
      const prevBeforeUpgrade = stillQuarantined.record.previousRevision;
      const upgradedFromQuarantine = await server2.client.plugin.upgrade({
        installId,
        pin: { version: "2.0.0" },
      });
      expect({
        status: upgradedFromQuarantine.root.record.status,
        activeVersion: upgradedFromQuarantine.root.record.pin.version,
        preservedHealthyPrevious:
          upgradedFromQuarantine.root.record.previousRevision ===
          prevBeforeUpgrade,
      }).toStrictEqual({
        status: "active",
        activeVersion: "2.0.0",
        preservedHealthyPrevious: true,
      });
    } finally {
      // server1 already closed above unless an error happened earlier
      await server1.close().catch(() => undefined);
    }
  });

  test("multi-hop coordinated rollback swaps 2-hop deps, reconciles dependents, and pre-registration assembly failure leaks zero revision leases", async () => {
    const store = createInMemoryStoreFetch({
      leaf: {
        name: "leaf",
        releases: [
          {
            version: "1.0.0",
            manifest: { skills: "./skills" },
            files: {
              "skills/leaf/SKILL.md":
                "---\nname: leaf\ndescription: leaf v1\n---\nv1",
            },
          },
          {
            version: "2.0.0",
            manifest: { skills: "./skills" },
            files: {
              "skills/leaf/SKILL.md":
                "---\nname: leaf\ndescription: leaf v2\n---\nv2",
            },
          },
        ],
      },
      mid: {
        name: "mid",
        releases: [
          {
            version: "1.0.0",
            manifest: {
              registryDependencies: { "@store/leaf": "^1.0.0" },
              skills: "./skills",
            },
            files: {
              "skills/mid/SKILL.md":
                "---\nname: mid\ndescription: mid v1\n---\nv1",
            },
          },
          {
            version: "2.0.0",
            manifest: {
              registryDependencies: { "@store/leaf": "^2.0.0" },
              skills: "./skills",
            },
            files: {
              "skills/mid/SKILL.md":
                "---\nname: mid\ndescription: mid v2\n---\nv2",
            },
          },
        ],
      },
      extra: {
        name: "extra",
        releases: [
          {
            version: "1.0.0",
            manifest: { skills: "./skills" },
            files: {
              "skills/extra/SKILL.md":
                "---\nname: extra\ndescription: extra v1\n---\nv1",
            },
          },
        ],
      },
      top: {
        name: "top",
        releases: [
          {
            version: "1.0.0",
            manifest: {
              registryDependencies: { "@store/mid": "^1.0.0" },
              skills: "./skills",
            },
            files: {
              "skills/top/SKILL.md":
                "---\nname: top\ndescription: top v1\n---\nv1",
            },
          },
          {
            version: "2.0.0",
            manifest: {
              registryDependencies: {
                "@store/mid": "^2.0.0",
                "@store/extra": "^1.0.0",
              },
              skills: "./skills",
            },
            files: {
              "skills/top/SKILL.md":
                "---\nname: top\ndescription: top v2\n---\nv2",
            },
          },
        ],
      },
    });

    const server = track(
      await createTestServer("aify-multihop-lease-", {
        registryFetch: store.fetch,
      })
    );
    await configureTestModel(server);
    await addStoreRegistry(server);

    const topV1 = await server.client.plugin.install({
      item: { canonicalId: "@store/top" },
      pin: { version: "1.0.0" },
    });
    const topId = topV1.root.record.installId;

    // Pre-registration failure window: resolveSessionHost followed by createSessionAgent throwing
    // (missing subagentFactory) must leave 0 active revision leases.
    const modelRef = { providerId: "test-provider", modelId: "m1" };
    const host = await server.runtime.resolveSessionHost({
      sessionId: "sess-fail-window",
      botId: DEFAULT_BOT_ID,
      model: modelRef,
    });
    expect(server.runtime.pluginRevisionLeases.activeLeaseCount(topId)).toBe(0);
    await expect(
      createSessionAgent({
        ...host,
        sessionId: "sess-fail-window",
        approvalPolicy: "edit",
        model: { ref: modelRef },
        store: {} as unknown as AgentStore,
        session: new AgentSession({ turns: [] }),
        // Deliberately omit subagentFactory so createSessionAgent throws before extension registration.
      })
    ).rejects.toThrow(/subagentFactory/);
    expect(server.runtime.pluginRevisionLeases.activeLeaseCount(topId)).toBe(0);

    // Upgrade top v1 -> v2 co-upgrades mid v1->v2, leaf v1->v2, and installs extra v1.
    await server.client.plugin.upgrade({
      installId: topId,
      pin: { version: "2.0.0" },
    });
    const extraRecBeforeRb =
      await server.runtime.installRecordRepo.findByCanonicalId("@store/extra");
    expect(extraRecBeforeRb?.dependents).toStrictEqual([topId]);

    // Rollback top v2 -> v1 must transitively co-rollback mid & leaf AND drop topId from extra.dependents!
    const rb = await server.client.plugin.rollback({ installId: topId });
    const extraRecAfterRb =
      await server.runtime.installRecordRepo.findByCanonicalId("@store/extra");
    expect({
      rolledBack: rb.rolledBack
        .map((o) => `${o.record.canonicalId}@${o.record.pin.version}`)
        .toSorted(),
      extraDependentsAfterRollback: extraRecAfterRb?.dependents,
    }).toStrictEqual({
      rolledBack: ["@store/leaf@1.0.0", "@store/mid@1.0.0", "@store/top@1.0.0"],
      extraDependentsAfterRollback: [],
    });
  });
});
