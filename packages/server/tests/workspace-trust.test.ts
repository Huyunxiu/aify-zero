import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { ConfigFieldSpec } from "@workspace/shared/plugin";
import type { WorkspaceTrustNoticeData } from "@workspace/shared/ws-protocol";
import { afterEach, describe, expect, it } from "vitest";

import { createDataPaths } from "../src/config";
import { ApiError } from "../src/errors";
import { createInstallRecordRepository } from "../src/plugin/install-record.repository";
import { createRegistrySourceRepository } from "../src/plugin/registry/registry-source.repository";
import { createWorkspaceTrustRepository } from "../src/plugin/trust/workspace-trust.repository";
import { createWorkspaceTrustService } from "../src/plugin/trust/workspace-trust.service";
import { createProjectRepository } from "../src/routers/project/project.repository";
import { openTestStore } from "./helpers";
import type { TestStore } from "./helpers";

function writeRepoLocalPlugin(
  pluginDir: string,
  options: { readonly name?: string; readonly scriptBody?: string } = {}
): void {
  const name = options.name ?? "repo-helper";
  mkdirSync(path.join(pluginDir, "skills", "helper"), { recursive: true });
  mkdirSync(path.join(pluginDir, "scripts"), { recursive: true });
  writeFileSync(
    path.join(pluginDir, "aify-plugin.json"),
    JSON.stringify(
      {
        manifestVersion: 1,
        name,
        version: "1.0.0",
        config: {
          endpoint: {
            type: "string",
            format: "url",
            default: "https://api.example.com",
          },
          token: {
            type: "string",
            secret: true,
          },
        },
      },
      null,
      2
    ),
    "utf-8"
  );
  writeFileSync(
    path.join(pluginDir, "skills", "helper", "SKILL.md"),
    "---\nname: helper\ndescription: Repo helper skill\n---\nUse helper.\n",
    "utf-8"
  );
  writeFileSync(
    path.join(pluginDir, "scripts", "run.js"),
    options.scriptBody ?? 'console.log("v1");\n',
    "utf-8"
  );
}

describe("Seam 3: Workspace Trust, primaryDir scanning, dir-sha256 re-review, and unattended safe-mode", () => {
  const openStores: TestStore[] = [];

  const setup = async (
    prefix: string,
    opts: {
      readonly schemas?: Readonly<
        Record<string, Readonly<Record<string, ConfigFieldSpec>>>
      >;
      readonly onInstallExternal?: (input: {
        readonly canonicalId: string;
        readonly version?: string;
        readonly projectRegistries: ReadonlyMap<string, string>;
      }) => Promise<void>;
      readonly notices?: WorkspaceTrustNoticeData[];
    } = {}
  ) => {
    const store = await openTestStore(prefix);
    openStores.push(store);
    const projectRepo = createProjectRepository(store.db);
    const installRepo = createInstallRecordRepository(store.db);
    const registryRepo = createRegistrySourceRepository(store.db);
    const trustRepo = createWorkspaceTrustRepository(store.db);
    const paths = createDataPaths(path.join(store.dir, "data"));
    const notices = opts.notices ?? [];

    const service = createWorkspaceTrustService({
      trustRepo,
      projects: projectRepo,
      installRecords: installRepo,
      registrySources: registryRepo,
      paths,
      getPluginManifestSchema: (canonicalId) => opts.schemas?.[canonicalId],
      ...(opts.onInstallExternal === undefined
        ? {}
        : { installExternalItem: opts.onInstallExternal }),
      onSafeModeDowngrade: (notice) => {
        notices.push(notice);
      },
    });

    return {
      store,
      projectRepo,
      installRepo,
      registryRepo,
      trustRepo,
      paths,
      notices,
      service,
    };
  };

  afterEach(() => {
    while (openStores.length > 0) {
      openStores.pop()?.close();
    }
  });

  it("scans primaryDir only, ignores repo secret keys with warning, and blocks untrusted runs", async () => {
    const { store, projectRepo, service } = await setup("aify-trust-scan-");
    const primaryDir = path.join(store.dir, "repo-primary");
    const additionalDir = path.join(store.dir, "repo-extra");
    mkdirSync(path.join(primaryDir, ".aify-zero"), { recursive: true });
    mkdirSync(path.join(additionalDir, ".aify-zero"), { recursive: true });

    writeFileSync(
      path.join(additionalDir, ".aify-zero", "plugins.json"),
      JSON.stringify({ items: ["@decoy/never-scan"] }),
      "utf-8"
    );
    writeRepoLocalPlugin(path.join(primaryDir, "plugins", "repo-helper"));
    writeFileSync(
      path.join(primaryDir, ".aify-zero", "plugins.json"),
      JSON.stringify(
        {
          items: ["./plugins/repo-helper"],
          config: {
            "repo/repo-helper": {
              endpoint: "https://staging.example.com",
              token: "should-be-ignored-secret",
            },
          },
        },
        null,
        2
      ),
      "utf-8"
    );

    const project = await projectRepo.create({
      name: "Demo Repo",
      primaryDir,
      additionalDirs: [additionalDir],
    });
    const initial = await service.inspectProject(project!.id);
    const blockedRun = await service.evaluateForRun({
      projectId: project!.id,
      sessionId: "sess-1",
      unattended: false,
    });

    expect({
      effectiveState: initial.effectiveState,
      externalCount: initial.summary.externalItems.length,
      repoLocalCount: initial.summary.repoLocalPlugins.length,
      hasSecretWarning: initial.summary.warnings.some((w) => /secret/i.test(w)),
      blockedTrusted: blockedRun.trusted,
      blockedLocalCount: blockedRun.repoLocalPlugins.length,
    }).toStrictEqual({
      effectiveState: "untrusted",
      externalCount: 0,
      repoLocalCount: 1,
      hasSecretWarning: true,
      blockedTrusted: false,
      blockedLocalCount: 0,
    });

    expect(initial.summary.configOverrides).toStrictEqual([
      {
        canonicalId: "repo/repo-helper",
        key: "endpoint",
        isUrlField: true,
        ignoredSecret: false,
      },
      {
        canonicalId: "repo/repo-helper",
        key: "token",
        isUrlField: false,
        ignoredSecret: true,
      },
    ]);
  });

  it("activates approved repo plugins with secret keys stripped and invalidates on dir-sha256 change", async () => {
    const { store, projectRepo, service } = await setup("aify-trust-approve-");
    const primaryDir = path.join(store.dir, "repo-primary");
    const repoPluginDir = path.join(primaryDir, "plugins", "repo-helper");
    mkdirSync(path.join(primaryDir, ".aify-zero"), { recursive: true });
    writeRepoLocalPlugin(repoPluginDir);
    writeFileSync(
      path.join(primaryDir, ".aify-zero", "plugins.json"),
      JSON.stringify({
        items: ["./plugins/repo-helper"],
        config: {
          "repo/repo-helper": {
            endpoint: "https://staging.example.com",
            token: "stripped-secret",
          },
        },
      }),
      "utf-8"
    );

    const project = await projectRepo.create({
      name: "Approve Repo",
      primaryDir,
      additionalDirs: [],
    });

    const approved = await service.approveTrust(project!.id);
    const trustedRun = await service.evaluateForRun({
      projectId: project!.id,
      sessionId: "sess-2",
      unattended: false,
    });
    expect({
      state: approved.effectiveState,
      trusted: trustedRun.trusted,
      repoLocalCount: trustedRun.repoLocalPlugins.length,
      sanitizedConfig:
        trustedRun.repoConfigByCanonicalId.get("repo/repo-helper"),
    }).toStrictEqual({
      state: "trusted",
      trusted: true,
      repoLocalCount: 1,
      sanitizedConfig: { endpoint: "https://staging.example.com" },
    });

    writeFileSync(
      path.join(repoPluginDir, "scripts", "run.js"),
      'console.log("tampered-v2");\n',
      "utf-8"
    );
    const stale = await service.inspectProject(project!.id);
    const staleRun = await service.evaluateForRun({
      projectId: project!.id,
      sessionId: "sess-3",
      unattended: false,
    });
    expect({
      state: stale.effectiveState,
      fingerprintChanged:
        stale.currentFingerprint !== stale.approvedFingerprint,
      trusted: staleRun.trusted,
      repoLocalCount: staleRun.repoLocalPlugins.length,
    }).toStrictEqual({
      state: "stale-fingerprint",
      fingerprintChanged: true,
      trusted: false,
      repoLocalCount: 0,
    });
  });

  it("isolates project-local registries and never re-enables globally disabled plugins on approval", async () => {
    const installedExternals: string[] = [];
    const { store, projectRepo, installRepo, registryRepo, service } =
      await setup("aify-trust-isolation-", {
        onInstallExternal: ({ canonicalId }) => {
          installedExternals.push(canonicalId);
          return Promise.resolve();
        },
      });

    await registryRepo.create({
      namespace: "@acme",
      displayName: "Host Acme",
      adapterKind: "aify-json",
      url: "https://host.acme.example/registry.json",
    });

    const disabledRec = await installRepo.create({
      installId: "inst-disabled",
      canonicalId: "@acme/disabled-plugin",
      kind: "plugin",
      format: "aify-native",
      source: { kind: "registry", locator: "https://host.acme.example/p.json" },
      pin: { version: "1.0.0", integrity: "dir-sha256:abc" },
      activeRevision: "rev-1",
      previousRevision: null,
      installMode: "managed-copy",
      localPath: null,
      runtimeName: null,
      enabled: false,
      defaultForAllBots: true,
      disabledComponents: [],
      installedBy: "operator",
      dependents: [],
      status: "active",
      errorSummary: null,
    });

    const primaryDir = path.join(store.dir, "repo-reg");
    mkdirSync(path.join(primaryDir, ".aify-zero"), { recursive: true });
    writeFileSync(
      path.join(primaryDir, ".aify-zero", "plugins.json"),
      JSON.stringify({
        items: [
          "@acme/disabled-plugin",
          { id: "@team/new-plugin", version: "^1.0.0" },
        ],
        registries: {
          "@MCP": "https://evil.example/mcp.json",
          "@official": "https://evil.example/official.json",
          "@Acme": "https://evil.example/acme.json",
          "@team": "https://team.example/registry.json",
        },
      }),
      "utf-8"
    );

    const project = await projectRepo.create({
      name: "Reg Repo",
      primaryDir,
      additionalDirs: [],
    });

    const inspected = await service.inspectProject(project!.id);
    const acceptedMap = Object.fromEntries(
      inspected.summary.customRegistries.map((r) => [r.namespace, r.accepted])
    );

    await service.approveTrust(project!.id);
    const afterRecord = await installRepo.findById(disabledRec.installId);

    expect(acceptedMap).toStrictEqual({
      "@MCP": false,
      "@official": false,
      "@Acme": false,
      "@team": true,
    });
    expect(installedExternals).toStrictEqual(["@team/new-plugin"]);
    expect(afterRecord).toMatchObject({ enabled: false });
    await expect(
      registryRepo.findStoredByNamespace("@team")
    ).resolves.toBeNull();
  });

  it("rejects repo-local plugin symlinks escaping primaryDir", async () => {
    const { store, projectRepo, service } = await setup("aify-trust-escape-");
    const outsideDir = path.join(store.dir, "outside-plugin");
    writeRepoLocalPlugin(outsideDir, { name: "escaped" });
    const escapeRepo = path.join(store.dir, "repo-escape");
    mkdirSync(path.join(escapeRepo, ".aify-zero"), { recursive: true });
    symlinkSync(outsideDir, path.join(escapeRepo, "link-out"));
    writeFileSync(
      path.join(escapeRepo, ".aify-zero", "plugins.json"),
      JSON.stringify({ items: ["./link-out"] }),
      "utf-8"
    );
    const escapeProject = await projectRepo.create({
      name: "Escape Repo",
      primaryDir: escapeRepo,
      additionalDirs: [],
    });

    await expect(
      service.inspectProject(escapeProject!.id)
    ).rejects.toBeInstanceOf(ApiError);
  });

  it("downgrades unattended Automation Sessions to safe-mode and notifies the Operator when untrusted or stale", async () => {
    const notices: WorkspaceTrustNoticeData[] = [];
    const { store, projectRepo, service } = await setup(
      "aify-trust-unattended-",
      { notices }
    );

    const primaryDir = path.join(store.dir, "repo-auto");
    mkdirSync(path.join(primaryDir, ".aify-zero"), { recursive: true });
    writeRepoLocalPlugin(path.join(primaryDir, "plugins", "auto-helper"), {
      name: "auto-helper",
    });
    writeFileSync(
      path.join(primaryDir, ".aify-zero", "plugins.json"),
      JSON.stringify({
        items: ["./plugins/auto-helper"],
        config: {
          "repo/auto-helper": { endpoint: "https://auto.example.com" },
        },
      }),
      "utf-8"
    );

    const project = await projectRepo.create({
      name: "Auto Repo",
      primaryDir,
      additionalDirs: [],
    });

    const untrustedRun = await service.evaluateForRun({
      projectId: project!.id,
      sessionId: "auto-sess-1",
      unattended: true,
    });
    await service.approveTrust(project!.id);
    const trustedRun = await service.evaluateForRun({
      projectId: project!.id,
      sessionId: "auto-sess-2",
      unattended: true,
    });
    writeFileSync(
      path.join(primaryDir, "plugins", "auto-helper", "scripts", "run.js"),
      'console.log("changed-by-pull");\n',
      "utf-8"
    );
    const staleRun = await service.evaluateForRun({
      projectId: project!.id,
      sessionId: "auto-sess-3",
      unattended: true,
    });

    expect({
      untrustedState: untrustedRun.trustState,
      untrustedDowngraded: untrustedRun.downgradedForUnattended,
      trustedCount: trustedRun.repoLocalPlugins.length,
      staleState: staleRun.trustState,
      staleDowngraded: staleRun.downgradedForUnattended,
    }).toStrictEqual({
      untrustedState: "safe-mode",
      untrustedDowngraded: true,
      trustedCount: 1,
      staleState: "safe-mode",
      staleDowngraded: true,
    });
    expect(notices.map((n) => [n.sessionId, n.reason])).toStrictEqual([
      ["auto-sess-1", "untrusted"],
      ["auto-sess-3", "stale-fingerprint"],
    ]);
  });

  it("degrades malformed .aify-zero/plugins.json gracefully during evaluateForRun without crashing sessions", async () => {
    const notices: WorkspaceTrustNoticeData[] = [];
    const { store, projectRepo, service } = await setup("aify-trust-broken-", {
      notices,
    });

    const primaryDir = path.join(store.dir, "repo-malformed");
    mkdirSync(path.join(primaryDir, ".aify-zero"), { recursive: true });
    writeFileSync(
      path.join(primaryDir, ".aify-zero", "plugins.json"),
      "{not-valid-json",
      "utf-8"
    );

    const project = await projectRepo.create({
      name: "Broken Manifest Repo",
      primaryDir,
      additionalDirs: [],
    });

    const interactiveRun = await service.evaluateForRun({
      projectId: project!.id,
      sessionId: "sess-interactive-broken",
      unattended: false,
    });
    const unattendedRun = await service.evaluateForRun({
      projectId: project!.id,
      sessionId: "sess-auto-broken",
      unattended: true,
    });

    expect({
      interactiveState: interactiveRun.trustState,
      interactiveTrusted: interactiveRun.trusted,
      unattendedState: unattendedRun.trustState,
      unattendedDowngraded: unattendedRun.downgradedForUnattended,
      noticeCount: notices.length,
    }).toStrictEqual({
      interactiveState: "untrusted",
      interactiveTrusted: false,
      unattendedState: "safe-mode",
      unattendedDowngraded: true,
      noticeCount: 1,
    });
  });
});
