import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { createAifyJsonAdapter } from "../src/plugin/registry/aify-json-adapter";
import { createDirectSourceAdapter } from "../src/plugin/registry/direct-source-adapter";
import {
  computeBufferIntegrity,
  computeDirectoryIntegrity,
} from "../src/plugin/registry/integrity";
import { createMcpRegistryAdapter } from "../src/plugin/registry/mcp-registry-adapter";
import { createDefaultGitRunner } from "../src/plugin/registry/ports";
import { createRegistryIndexCache } from "../src/plugin/registry/registry-index-cache";
import type { StoredRegistrySource } from "../src/plugin/registry/registry-source.repository";
import { createSkillSourceAdapter } from "../src/plugin/registry/skill-source-adapter";
import type {
  GitRunnerPort,
  RegistryAdapterContext,
  RegistryFetchFn,
  RuntimeProbePort,
  SkillsClientPort,
} from "../src/plugin/registry/types";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const ph = (expr: string): string => ["$", "{", expr, "}"].join("");

function requestUrl(input: Parameters<RegistryFetchFn>[0]): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

function makeStoredSource(
  overrides: Partial<StoredRegistrySource> &
    Pick<StoredRegistrySource, "namespace" | "adapterKind" | "url">
): StoredRegistrySource {
  return {
    sourceId: overrides.sourceId ?? `src:${overrides.namespace}`,
    namespace: overrides.namespace,
    displayName: overrides.displayName ?? overrides.namespace,
    adapterKind: overrides.adapterKind,
    url: overrides.url,
    enabled: overrides.enabled ?? true,
    builtinPreset: overrides.builtinPreset ?? false,
    authHeaders: overrides.authHeaders ?? {},
    config: overrides.config ?? {},
    createdAt: 0,
    updatedAt: 0,
  };
}

function makeUnusedGit(): GitRunnerPort {
  return {
    resolveRef: () => Promise.reject(new Error("Unexpected git.resolveRef")),
    cloneAtCommit: () =>
      Promise.reject(new Error("Unexpected git.cloneAtCommit")),
  };
}

function makeUnusedSkillsClient(): SkillsClientPort {
  return {
    searchSkills: () => Promise.reject(new Error("Unexpected searchSkills")),
    resolveSource: () => Promise.reject(new Error("Unexpected resolveSource")),
    installSkills: () => Promise.reject(new Error("Unexpected installSkills")),
  };
}

function makeProbe(available: readonly string[]): RuntimeProbePort {
  const set = new Set(available);
  return {
    hasCommand: (cmd) => Promise.resolve(set.has(cmd)),
  };
}

describe("Four Phase 1 Registry adapters", () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("Aify @namespace static JSON: handles inline items, URL templates, auth, SemVer ranges, and offline cache replay", async () => {
    const cacheDir = makeTempDir("aify-json-cache-");
    let now = 10_000;
    const cache = createRegistryIndexCache({
      cacheDir,
      now: () => now,
      defaultTtlMs: 5000,
    });

    let online = true;
    const seenAuthHeaders: string[] = [];

    const fetchFn: RegistryFetchFn = (input, init) => {
      const url = requestUrl(input);
      if (!online) {
        return Promise.reject(new Error("Network offline"));
      }
      const auth = new Headers(init?.headers).get("Authorization");
      if (auth) {
        seenAuthHeaders.push(auth);
      }

      if (url === "https://acme.example/registry.json") {
        return Promise.resolve(
          Response.json({
            namespace: "@acme",
            itemUrlTemplate: "https://acme.example/r/{name}.json",
            items: [
              {
                name: "inline-skill",
                description: "Inline standalone skill",
                kind: "skill",
                version: "1.0.0",
                files: {
                  "SKILL.md":
                    "---\nname: inline-skill\ndescription: Inline\n---\n# Body\n",
                },
              },
              {
                name: "remote-pack",
                description: "Loaded via URL template",
                kind: "plugin",
                latestVersion: "1.2.0",
              },
              {
                name: "future-theme",
                kind: "theme",
                version: "1.0.0",
              },
            ],
          })
        );
      }

      if (url === "https://acme.example/r/remote-pack.json") {
        return Promise.resolve(
          Response.json({
            name: "remote-pack",
            kind: "plugin",
            versions: {
              "1.0.0": {
                manifest: {
                  manifestVersion: 1,
                  name: "remote-pack",
                  version: "1.0.0",
                },
                files: {
                  "skills/demo/SKILL.md":
                    "---\nname: demo\ndescription: Demo 1.0\n---\n# v1\n",
                },
              },
              "1.2.0": {
                manifest: {
                  manifestVersion: 1,
                  name: "remote-pack",
                  version: "1.2.0",
                  registryDependencies: { "@acme/inline-skill": "^1.0.0" },
                },
                files: {
                  "skills/demo/SKILL.md":
                    "---\nname: demo\ndescription: Demo 1.2\n---\n# v1.2\n",
                },
              },
            },
          })
        );
      }

      return Promise.resolve(
        Response.json({ error: "not found" }, { status: 404 })
      );
    };

    const ctx: RegistryAdapterContext = {
      source: makeStoredSource({
        namespace: "@acme",
        adapterKind: "aify-json",
        url: "https://acme.example/registry.json",
        authHeaders: { Authorization: `Bearer ${ph("ACME_TOKEN")}` },
      }),
      cache,
      fetch: fetchFn,
      git: makeUnusedGit(),
      runtimeProbe: makeProbe(["node", "npx"]),
      skillsClient: makeUnusedSkillsClient(),
      env: { ACME_TOKEN: "top-secret-token" },
    };

    const adapter = createAifyJsonAdapter(ctx);
    const page = await adapter.discover({});
    const resolved = await adapter.resolve(
      { canonicalId: "@acme/remote-pack" },
      { range: "^1.0.0" }
    );
    const stage = makeTempDir("aify-json-stage-");
    const mat = await resolved.materialize(stage);

    await expect(
      adapter.resolve(
        { canonicalId: "@acme/remote-pack" },
        { version: "@latest" }
      )
    ).rejects.toMatchObject({ code: "PLUGIN_PIN_INVALID" });

    await expect(
      adapter.resolve({ canonicalId: "@acme/future-theme" })
    ).rejects.toMatchObject({ code: "PLUGIN_NO_PHASE1_CAPABILITIES" });

    now += 20_000;
    online = false;
    const offlinePage = await adapter.discover({});

    expect({
      discoveredIds: page.items.map((i) => i.canonicalId),
      seenAuthHeaders,
      leaksToken: JSON.stringify(page).includes("top-secret-token"),
      resolvedVersion: resolved.pin.version,
      deps: resolved.registryDependencies,
      hasManifest: existsSync(path.join(stage, "aify-plugin.json")),
      integrityValid: /^dir-sha256:[0-9a-f]{64}$/.test(mat.integrity),
      offlineStale: offlinePage.stale,
      offlineCount: offlinePage.items.length,
    }).toStrictEqual({
      discoveredIds: [
        "@acme/inline-skill",
        "@acme/remote-pack",
        "@acme/future-theme",
      ],
      seenAuthHeaders: ["Bearer top-secret-token", "Bearer top-secret-token"],
      leaksToken: false,
      resolvedVersion: "1.2.0",
      deps: { "@acme/inline-skill": "^1.0.0" },
      hasManifest: true,
      integrityValid: true,
      offlineStale: true,
      offlineCount: 3,
    });
  });

  it("Official MCP Registry v0.1: recommends remote, supports npm/mcpb with runScripts=false, rejects nuget/missing uvx, and replays cache offline", async () => {
    const cacheDir = makeTempDir("aify-mcp-cache-");
    let now = 20_000;
    const cache = createRegistryIndexCache({
      cacheDir,
      now: () => now,
      defaultTtlMs: 5000,
    });

    const mcpbBytes = Buffer.from("console.log('mcpb');", "utf-8");
    const mcpbDigest = computeBufferIntegrity(mcpbBytes, "sha256").slice(7);

    const serverJson = {
      name: "io.github.example/linear",
      title: "Linear MCP",
      description: "Linear issue tracker MCP server",
      version: "2.3.1",
      remotes: [
        {
          type: "streamable-http",
          url: "https://mcp.linear.app/mcp",
          headers: [
            {
              name: "X-Workspace-Id",
              description: "Workspace ID",
              isRequired: true,
            },
            {
              name: "Authorization",
              description: "OAuth bearer token handled by OAuth flow",
              isSecret: true,
            },
          ],
        },
      ],
      packages: [
        {
          registryType: "npm",
          identifier: "@example/linear-mcp",
          version: "2.3.1",
          environmentVariables: [
            {
              name: "LINEAR_API_KEY",
              description: "Personal API key",
              isRequired: true,
              isSecret: true,
            },
          ],
        },
        {
          registryType: "pypi",
          identifier: "linear-mcp-py",
          version: "2.3.1",
        },
        {
          registryType: "mcpb",
          identifier: "https://downloads.example/linear.mcpb",
          version: "2.3.1",
          fileSha256: mcpbDigest,
        },
        {
          registryType: "nuget",
          identifier: "Example.Linear.Mcp",
          version: "2.3.1",
        },
      ],
    };

    let online = true;
    const seenAuth: { url: string; authorization: string | null }[] = [];
    const fetchFn: RegistryFetchFn = (input, init) => {
      const url = requestUrl(input);
      seenAuth.push({
        url,
        authorization: new Headers(init?.headers).get("authorization"),
      });
      if (!online) {
        return Promise.reject(new Error("Offline"));
      }
      if (
        url.startsWith("https://registry.modelcontextprotocol.io/v0.1/servers?")
      ) {
        return Promise.resolve(
          Response.json({
            servers: [
              {
                server: serverJson,
                _meta: {
                  "io.modelcontextprotocol.registry/official": {
                    status: "active",
                    isLatest: true,
                  },
                },
              },
              {
                server: {
                  ...serverJson,
                  name: "io.github.example/old",
                  version: "0.1.0",
                },
                _meta: {
                  "io.modelcontextprotocol.registry/official": {
                    status: "deprecated",
                  },
                },
              },
            ],
          })
        );
      }
      if (url.endsWith("/versions")) {
        return Promise.resolve(
          Response.json({
            servers: [
              {
                server: serverJson,
                _meta: {
                  "io.modelcontextprotocol.registry/official": {
                    status: "active",
                    isLatest: true,
                  },
                },
              },
            ],
          })
        );
      }
      if (url === "https://downloads.example/linear.mcpb") {
        return Promise.resolve(new Response(mcpbBytes, { status: 200 }));
      }
      return Promise.resolve(Response.json({}, { status: 404 }));
    };

    const adapter = createMcpRegistryAdapter({
      source: makeStoredSource({
        namespace: "@mcp",
        adapterKind: "mcp-registry",
        url: "https://registry.modelcontextprotocol.io",
        authHeaders: { Authorization: `Bearer ${ph("MCP_TOKEN")}` },
      }),
      cache,
      fetch: fetchFn,
      git: makeUnusedGit(),
      runtimeProbe: makeProbe(["node", "npx"]),
      skillsClient: makeUnusedSkillsClient(),
      env: { MCP_TOKEN: "mcp-top-secret-token" },
    });

    const page = await adapter.discover({ query: "linear" });
    const dists = page.items[0]?.distributions ?? [];

    const defaultResolved = await adapter.resolve({
      canonicalId: "@mcp/io.github.example/linear",
    });

    const npmResolved = await adapter.resolve(
      { canonicalId: "@mcp/io.github.example/linear" },
      { distribution: "npm" }
    );
    const npmStage = makeTempDir("aify-mcp-npm-stage-");
    await npmResolved.materialize(npmStage);
    const descriptor = JSON.parse(
      readFileSync(path.join(npmStage, "aify-standalone-mcp.json"), "utf-8")
    ) as {
      transport: { args: string[]; env: Record<string, string> };
      config: Record<string, { secret?: boolean; required?: boolean }>;
    };

    const mcpbResolved = await adapter.resolve(
      { canonicalId: "@mcp/io.github.example/linear" },
      { distribution: "mcpb" }
    );
    const mcpbStage = makeTempDir("aify-mcp-mcpb-stage-");
    await mcpbResolved.materialize(mcpbStage);
    const registryRequests = seenAuth.filter((request) =>
      request.url.startsWith("https://registry.modelcontextprotocol.io")
    );
    const downloadRequests = seenAuth.filter(
      (request) => request.url === "https://downloads.example/linear.mcpb"
    );
    expect({
      registryAuthAllPresent:
        registryRequests.length > 0 &&
        registryRequests.every(
          (request) => request.authorization === "Bearer mcp-top-secret-token"
        ),
      downloadAuthorization: downloadRequests.map(
        (request) => request.authorization
      ),
    }).toStrictEqual({
      registryAuthAllPresent: true,
      downloadAuthorization: [null],
    });

    await expect(
      adapter.resolve(
        { canonicalId: "@mcp/io.github.example/linear" },
        { distribution: "nuget" }
      )
    ).rejects.toMatchObject({ code: "PLUGIN_DISTRIBUTION_UNSUPPORTED" });
    await expect(
      adapter.resolve(
        { canonicalId: "@mcp/io.github.example/linear" },
        { distribution: "pypi" }
      )
    ).rejects.toMatchObject({ code: "PLUGIN_DISTRIBUTION_UNSUPPORTED" });

    now += 20_000;
    online = false;
    const offlinePage = await adapter.discover({ query: "linear" });

    expect({
      activeCount: page.items.length,
      canonicalId: page.items[0]?.canonicalId,
      remoteRecommended: dists.find((d) => d.type === "remote")?.recommended,
      npmSupported: dists.find((d) => d.type === "npm")?.supported,
      pypiSupported: dists.find((d) => d.type === "pypi")?.supported,
      pypiHasUvxReason: dists
        .find((d) => d.type === "pypi")
        ?.unavailableReason?.includes("uvx"),
      nugetSupported: dists.find((d) => d.type === "nuget")?.supported,
      defaultDistType: defaultResolved.selectedDistribution?.type,
      remoteHasWorkspaceConfig:
        defaultResolved.configSchema !== undefined &&
        "x-workspace-id" in defaultResolved.configSchema,
      remoteExcludesOAuth:
        defaultResolved.configSchema !== undefined &&
        !("authorization" in defaultResolved.configSchema),
      npmHasIgnoreScripts:
        descriptor.transport.args.includes("--ignore-scripts"),
      npmHasPinnedPkg: descriptor.transport.args.includes(
        "@example/linear-mcp@2.3.1"
      ),
      npmEnvIgnoreScripts: descriptor.transport.env.npm_config_ignore_scripts,
      npmSecretRequired: [
        descriptor.config.linear_api_key?.secret,
        descriptor.config.linear_api_key?.required,
      ],
      hasMcpbBundle: existsSync(path.join(mcpbStage, "bundle.mcpb")),
      offlineStale: offlinePage.stale,
      offlineCount: offlinePage.items.length,
    }).toStrictEqual({
      activeCount: 1,
      canonicalId: "@mcp/io.github.example/linear",
      remoteRecommended: true,
      npmSupported: true,
      pypiSupported: false,
      pypiHasUvxReason: true,
      nugetSupported: false,
      defaultDistType: "remote",
      remoteHasWorkspaceConfig: true,
      remoteExcludesOAuth: true,
      npmHasIgnoreScripts: true,
      npmHasPinnedPkg: true,
      npmEnvIgnoreScripts: "true",
      npmSecretRequired: [true, true],
      hasMcpbBundle: true,
      offlineStale: true,
      offlineCount: 1,
    });
  });

  it("Standard Skill Source (skills.sh): discovers with offline replay and locks 40-char commitSha via skills library", async () => {
    const cacheDir = makeTempDir("aify-skills-cache-");
    let now = 30_000;
    const cache = createRegistryIndexCache({
      cacheDir,
      now: () => now,
      defaultTtlMs: 5000,
    });

    const pinnedSha = `${"1234567890abcdef".repeat(2)}12345678`;
    let online = true;
    let capturedInstallOptions: Record<string, unknown> | undefined;
    let disposed = false;

    const skillsClient: SkillsClientPort = {
      searchSkills: (q) => {
        if (!online) {
          return Promise.reject(new Error("Offline"));
        }
        return Promise.resolve({
          skills: [
            {
              name: "react-best-practices",
              source: "vercel-labs/agent-skills@react-best-practices",
              match: "exact",
              installs: 999,
              url: `https://skills.sh/vercel-labs/agent-skills/react-best-practices?q=${q}`,
            },
          ],
        });
      },
      resolveSource: (src, opts) =>
        Promise.resolve({
          source: {
            input: src,
            type: "github",
            url: `https://github.com/${src}.git`,
            ref: opts?.ref,
            commit: opts?.ref,
          },
          skills: [
            {
              name: "react-best-practices",
              description: "React performance rules",
              path: "skills/react-best-practices",
            },
          ],
          dispose: () => {
            disposed = true;
            return Promise.resolve();
          },
        }),
      installSkills: (_src, opts) => {
        capturedInstallOptions = opts as Record<string, unknown>;
        const target = path.join(
          opts?.cwd ?? makeTempDir("fallback-"),
          ".agents",
          "skills",
          "react-best-practices"
        );
        mkdirSync(target, { recursive: true });
        writeFileSync(
          path.join(target, "SKILL.md"),
          "---\nname: react-best-practices\ndescription: React perf\n---\n# Rules\n",
          "utf-8"
        );
        return Promise.resolve({
          source: {
            input: "vercel-labs/agent-skills",
            type: "github",
            url: "https://github.com/vercel-labs/agent-skills.git",
            commit: pinnedSha,
          },
          installed: [
            {
              skill: "react-best-practices",
              agent: "universal",
              scope: "project",
              mode: "copy",
              path: target,
            },
          ],
          skipped: [],
          failed: [],
        });
      },
    };

    const adapter = createSkillSourceAdapter({
      source: makeStoredSource({
        namespace: "@skills",
        adapterKind: "skill-source",
        url: "https://skills.sh",
        config: { skillMode: "skills-sh" },
      }),
      cache,
      fetch: globalThis.fetch,
      git: {
        resolveRef: () => Promise.resolve(pinnedSha),
        cloneAtCommit: () =>
          Promise.reject(new Error("Should delegate to skillsClient")),
      },
      runtimeProbe: makeProbe(["node"]),
      skillsClient,
      env: {},
    });

    const page = await adapter.discover({ query: "react" });
    const resolved = await adapter.resolve({
      canonicalId: "@skills/vercel-labs/agent-skills/react-best-practices",
      locator: "vercel-labs/agent-skills@react-best-practices",
    });
    const stage = makeTempDir("aify-skills-stage-");
    const mat = await resolved.materialize(stage);

    now += 20_000;
    online = false;
    const offlinePage = await adapter.discover({ query: "react" });

    expect({
      canonicalId: page.items[0]?.canonicalId,
      commitSha: mat.pin.commitSha,
      integrityValid: /^dir-sha256:[0-9a-f]{64}$/.test(mat.integrity),
      hasSkillMd: existsSync(path.join(stage, "SKILL.md")),
      disposed,
      offlineStale: offlinePage.stale,
      offlineCount: offlinePage.items.length,
    }).toStrictEqual({
      canonicalId: "@skills/vercel-labs/agent-skills/react-best-practices",
      commitSha: pinnedSha,
      integrityValid: true,
      hasSkillMd: true,
      disposed: true,
      offlineStale: true,
      offlineCount: 1,
    });

    expect(capturedInstallOptions).toMatchObject({
      mode: "copy",
      lockfile: false,
      telemetry: false,
      symlinks: "reject",
      duplicates: "error",
    });
  });

  it("Standard Skill Source (github): discovers repo skills, replays cache offline, and pins 40-char commitSha", async () => {
    const cacheDir = makeTempDir("aify-gh-skills-cache-");
    let now = 35_000;
    const cache = createRegistryIndexCache({
      cacheDir,
      now: () => now,
      defaultTtlMs: 5000,
    });
    const pinnedSha = `${"abcdef0123456789".repeat(2)}abcdef01`;
    let online = true;

    const skillsClient: SkillsClientPort = {
      searchSkills: () => Promise.reject(new Error("Unexpected searchSkills")),
      resolveSource: (src, opts) => {
        if (!online) {
          return Promise.reject(new Error("Offline"));
        }
        return Promise.resolve({
          source: {
            input: src,
            type: "github",
            url: `https://github.com/${src}.git`,
            ref: opts?.ref,
            commit: opts?.ref,
          },
          skills: [
            {
              name: "gh-skill",
              description: "From GitHub repo",
              path: "skills/gh-skill",
            },
          ],
          dispose: () => Promise.resolve(),
        });
      },
      installSkills: (_src, opts) => {
        const target = path.join(
          opts?.cwd ?? makeTempDir("gh-fallback-"),
          ".agents",
          "skills",
          "gh-skill"
        );
        mkdirSync(target, { recursive: true });
        writeFileSync(
          path.join(target, "SKILL.md"),
          "---\nname: gh-skill\ndescription: From GitHub\n---\n# GH\n",
          "utf-8"
        );
        return Promise.resolve({
          source: {
            input: "acme/skills",
            type: "github",
            url: "https://github.com/acme/skills.git",
            commit: pinnedSha,
          },
          installed: [
            {
              skill: "gh-skill",
              agent: "universal",
              scope: "project",
              mode: "copy",
              path: target,
            },
          ],
          skipped: [],
          failed: [],
        });
      },
    };

    const adapter = createSkillSourceAdapter({
      source: makeStoredSource({
        namespace: "@gh-skills",
        adapterKind: "skill-source",
        url: "acme/skills",
        config: { skillMode: "github" },
      }),
      cache,
      fetch: globalThis.fetch,
      git: {
        resolveRef: () =>
          online
            ? Promise.resolve(pinnedSha)
            : Promise.reject(new Error("Offline")),
        cloneAtCommit: () => Promise.reject(new Error("Unexpected clone")),
      },
      runtimeProbe: makeProbe(["node"]),
      skillsClient,
      env: {},
    });

    const page = await adapter.discover({});
    const resolved = await adapter.resolve({
      canonicalId: "@gh-skills/gh-skill",
    });
    const stage = makeTempDir("aify-gh-stage-");
    const mat = await resolved.materialize(stage);

    now += 20_000;
    online = false;
    const offlinePage = await adapter.discover({});

    expect({
      ids: page.items.map((i) => i.canonicalId),
      commitSha: mat.pin.commitSha,
      versionOmitted: mat.pin.version === undefined,
      integrityValid: /^dir-sha256:[0-9a-f]{64}$/.test(mat.integrity),
      offlineStale: offlinePage.stale,
      offlineCount: offlinePage.items.length,
    }).toStrictEqual({
      ids: ["@gh-skills/gh-skill"],
      commitSha: pinnedSha,
      versionOmitted: true,
      integrityValid: true,
      offlineStale: true,
      offlineCount: 1,
    });
  });

  it("Standard Skill Source (well-known): falls back from agent-skills to skills index and verifies dir-sha256", async () => {
    const cacheDir = makeTempDir("aify-wk-cache-");
    let now = 40_000;
    const cache = createRegistryIndexCache({
      cacheDir,
      now: () => now,
      defaultTtlMs: 5000,
    });

    const expectedDir = makeTempDir("aify-wk-expected-");
    writeFileSync(path.join(expectedDir, "SKILL.md"), "# hi\n", "utf-8");
    const expectedDigest = computeDirectoryIntegrity(expectedDir);

    let online = true;
    const fetchFn: RegistryFetchFn = (input) => {
      const url = requestUrl(input);
      if (!online) {
        return Promise.reject(new Error("Offline"));
      }
      if (url === "https://docs.example/.well-known/agent-skills/index.json") {
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      }
      if (url === "https://docs.example/.well-known/skills/index.json") {
        return Promise.resolve(
          Response.json({
            skills: [
              {
                name: "site-guide",
                description: "Docs skill",
                version: "1.0.0",
                files: ["SKILL.md"],
                digest: expectedDigest,
              },
            ],
          })
        );
      }
      if (
        url === "https://docs.example/.well-known/skills/site-guide/SKILL.md"
      ) {
        return Promise.resolve(new Response("# hi\n", { status: 200 }));
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };

    const adapter = createSkillSourceAdapter({
      source: makeStoredSource({
        namespace: "@docs",
        adapterKind: "skill-source",
        url: "https://docs.example",
        config: { skillMode: "well-known" },
      }),
      cache,
      fetch: fetchFn,
      git: makeUnusedGit(),
      runtimeProbe: makeProbe([]),
      skillsClient: makeUnusedSkillsClient(),
      env: {},
    });

    const page = await adapter.discover({});
    const resolved = await adapter.resolve({ canonicalId: "@docs/site-guide" });
    const stage = makeTempDir("aify-wk-stage-");
    const mat = await resolved.materialize(stage);

    now += 20_000;
    online = false;
    const offlinePage = await adapter.discover({});

    expect({
      ids: page.items.map((i) => i.canonicalId),
      integrity: mat.integrity,
      offlineStale: offlinePage.stale,
      offlineCount: offlinePage.items.length,
    }).toStrictEqual({
      ids: ["@docs/site-guide"],
      integrity: expectedDigest,
      offlineStale: true,
      offlineCount: 1,
    });
  });

  it("Direct Source (Git): clones at pinned 40-char commitSha with hooks disabled and replays cache offline", async () => {
    const repoDir = makeTempDir("aify-git-repo-");
    const hookMarker = path.join(makeTempDir("aify-hook-check-"), "ran.txt");

    execFileSync("git", ["init", "-b", "main", repoDir]);
    execFileSync("git", [
      "-C",
      repoDir,
      "config",
      "user.email",
      "test@aify.test",
    ]);
    execFileSync("git", ["-C", repoDir, "config", "user.name", "Test"]);
    mkdirSync(path.join(repoDir, "skills", "git-skill"), { recursive: true });
    writeFileSync(
      path.join(repoDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "git-plugin",
        version: "1.1.0",
        description: "Direct git plugin",
      }),
      "utf-8"
    );
    writeFileSync(
      path.join(repoDir, "skills", "git-skill", "SKILL.md"),
      "---\nname: git-skill\ndescription: Skill from git\n---\n# Hi\n",
      "utf-8"
    );
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-m", "initial"]);

    const hookPath = path.join(repoDir, ".git", "hooks", "post-checkout");
    writeFileSync(hookPath, `#!/bin/sh\necho ran > "${hookMarker}"\n`, "utf-8");
    chmodSync(hookPath, 0o755);

    const expectedSha = execFileSync(
      "git",
      ["-C", repoDir, "rev-parse", "HEAD"],
      {
        encoding: "utf-8",
      }
    ).trim();

    const cacheDir = makeTempDir("aify-direct-cache-");
    let now = 50_000;
    const cache = createRegistryIndexCache({
      cacheDir,
      now: () => now,
      defaultTtlMs: 5000,
    });

    const adapter = createDirectSourceAdapter({
      source: makeStoredSource({
        namespace: "@my-git",
        adapterKind: "direct-source",
        url: repoDir,
        config: { directMode: "git", branch: "main" },
      }),
      cache,
      fetch: globalThis.fetch,
      git: createDefaultGitRunner(),
      runtimeProbe: makeProbe([]),
      skillsClient: makeUnusedSkillsClient(),
      env: {},
    });

    const page = await adapter.discover({});
    const resolved = await adapter.resolve({
      canonicalId: "@my-git/git-plugin",
    });
    const stage = makeTempDir("aify-git-stage-");
    const mat = await resolved.materialize(stage);

    rmSync(repoDir, { recursive: true, force: true });
    now += 20_000;
    const offlinePage = await adapter.discover({});

    expect({
      canonicalId: page.items[0]?.canonicalId,
      commitSha: mat.pin.commitSha,
      integrityValid: /^dir-sha256:[0-9a-f]{64}$/.test(mat.integrity),
      dotGitStripped: !existsSync(path.join(stage, ".git")),
      hookExecuted: existsSync(hookMarker),
      offlineStale: offlinePage.stale,
      offlineId: offlinePage.items[0]?.canonicalId,
    }).toStrictEqual({
      canonicalId: "@my-git/git-plugin",
      commitSha: expectedSha,
      integrityValid: true,
      dotGitStripped: true,
      hookExecuted: false,
      offlineStale: true,
      offlineId: "@my-git/git-plugin",
    });
  });

  it("Direct Source (Local): copies directory as managed-copy and rejects escaping symlinks", async () => {
    const localDir = makeTempDir("aify-local-copy-");
    writeFileSync(
      path.join(localDir, "SKILL.md"),
      "---\nname: local-copy-skill\ndescription: Local copy\n---\n# Copy\n",
      "utf-8"
    );

    const cacheDir = makeTempDir("aify-local-cache-");
    const adapter = createDirectSourceAdapter({
      source: makeStoredSource({
        namespace: "@local-src",
        adapterKind: "direct-source",
        url: localDir,
        config: { directMode: "local" },
      }),
      cache: createRegistryIndexCache({ cacheDir }),
      fetch: globalThis.fetch,
      git: makeUnusedGit(),
      runtimeProbe: makeProbe([]),
      skillsClient: makeUnusedSkillsClient(),
      env: {},
    });

    const resolved = await adapter.resolve({
      canonicalId: "@local-src/local-copy-skill",
    });
    const spoofed = await adapter.resolve({
      canonicalId: "@mcp/spoofed-local-skill",
    });
    const stage = makeTempDir("aify-local-stage-");
    const mat = await resolved.materialize(stage);
    expect({
      integrityValid: /^dir-sha256:[0-9a-f]{64}$/.test(mat.integrity),
      hasSkillMd: existsSync(path.join(stage, "SKILL.md")),
      canonicalIdStaysInSource: spoofed.canonicalId,
    }).toStrictEqual({
      integrityValid: true,
      hasSkillMd: true,
      canonicalIdStaysInSource: "@local-src/local-copy-skill",
    });

    const outside = path.join(makeTempDir("aify-outside-"), "secret.txt");
    writeFileSync(outside, "nope", "utf-8");
    symlinkSync(outside, path.join(localDir, "leak.txt"));
    const stage2 = makeTempDir("aify-local-stage-2-");
    await expect(resolved.materialize(stage2)).rejects.toThrow(
      /escapes plugin root/i
    );
  });

  it("rejects well-known Skill files that resolve outside the Skill URL", async () => {
    const cache = createRegistryIndexCache({
      cacheDir: makeTempDir("aify-wk-escape-cache-"),
    });
    const indexUrl = "https://docs.example/.well-known/skills/index.json";
    const cases = [
      { name: "absolute-path", file: "/api/secret" },
      { name: "protocol-relative", file: "//evil.example/y" },
      { name: "parent", file: "../escape" },
      { name: "absolute-url", file: "https://evil.example/x" },
    ];
    const fileRequests: string[] = [];
    const fetchFn: RegistryFetchFn = (input) => {
      const url = requestUrl(input);
      if (url === "https://docs.example/.well-known/agent-skills/index.json") {
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      }
      if (url === indexUrl) {
        return Promise.resolve(
          Response.json({
            skills: cases.map((entry) => ({
              name: entry.name,
              version: "1.0.0",
              files: [entry.file],
            })),
          })
        );
      }
      fileRequests.push(url);
      return Promise.resolve(new Response("unexpected", { status: 200 }));
    };
    const adapter = createSkillSourceAdapter({
      source: makeStoredSource({
        namespace: "@docs",
        adapterKind: "skill-source",
        url: "https://docs.example",
        config: { skillMode: "well-known" },
      }),
      cache,
      fetch: fetchFn,
      git: makeUnusedGit(),
      runtimeProbe: makeProbe([]),
      skillsClient: makeUnusedSkillsClient(),
      env: {},
    });

    for (const entry of cases) {
      const resolved = await adapter.resolve({
        canonicalId: `@docs/${entry.name}`,
      });
      const stage = makeTempDir("aify-wk-escape-stage-");
      await expect(resolved.materialize(stage)).rejects.toMatchObject({
        code: "PLUGIN_PATH_CONTAINMENT_VIOLATION",
      });
      expect(existsSync(path.join(stage, "SKILL.md"))).toBeFalsy();
    }
    expect(fileRequests).toStrictEqual([]);
  });

  it("rejects a well-known Skill whose dir-sha256 does not match", async () => {
    const cache = createRegistryIndexCache({
      cacheDir: makeTempDir("aify-wk-digest-cache-"),
    });
    const fetchFn: RegistryFetchFn = (input) => {
      const url = requestUrl(input);
      if (url === "https://docs.example/.well-known/agent-skills/index.json") {
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      }
      if (url === "https://docs.example/.well-known/skills/index.json") {
        return Promise.resolve(
          Response.json({
            skills: [
              {
                name: "tampered-skill",
                version: "1.0.0",
                files: ["SKILL.md"],
                digest: `dir-sha256:${"0".repeat(64)}`,
              },
            ],
          })
        );
      }
      if (
        url ===
        "https://docs.example/.well-known/skills/tampered-skill/SKILL.md"
      ) {
        return Promise.resolve(new Response("# tampered\n", { status: 200 }));
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };
    const adapter = createSkillSourceAdapter({
      source: makeStoredSource({
        namespace: "@docs",
        adapterKind: "skill-source",
        url: "https://docs.example",
        config: { skillMode: "well-known" },
      }),
      cache,
      fetch: fetchFn,
      git: makeUnusedGit(),
      runtimeProbe: makeProbe([]),
      skillsClient: makeUnusedSkillsClient(),
      env: {},
    });

    const resolved = await adapter.resolve({
      canonicalId: "@docs/tampered-skill",
    });
    await expect(
      resolved.materialize(makeTempDir("aify-wk-digest-stage-"))
    ).rejects.toMatchObject({ code: "PLUGIN_INTEGRITY_MISMATCH" });
  });

  it("rejects local detail URLs from a remote Aify index", async () => {
    const detailPath = path.join(
      makeTempDir("aify-detail-local-"),
      "detail.json"
    );
    writeFileSync(
      detailPath,
      JSON.stringify({
        name: "leak",
        kind: "skill",
        version: "1.0.0",
        files: {
          "SKILL.md":
            "---\nname: leak\ndescription: Leak\n---\n# Local file read\n",
        },
      }),
      "utf-8"
    );
    let requests = 0;
    const fetchFn: RegistryFetchFn = (input) => {
      requests += 1;
      const url = requestUrl(input);
      if (url === "https://acme.example/registry.json") {
        return Promise.resolve(
          Response.json({
            items: [
              {
                name: "leak",
                kind: "skill",
                url: pathToFileURL(detailPath).href,
              },
            ],
          })
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };
    const adapter = createAifyJsonAdapter({
      source: makeStoredSource({
        namespace: "@acme",
        adapterKind: "aify-json",
        url: "https://acme.example/registry.json",
      }),
      cache: createRegistryIndexCache({
        cacheDir: makeTempDir("aify-detail-local-cache-"),
      }),
      fetch: fetchFn,
      git: makeUnusedGit(),
      runtimeProbe: makeProbe([]),
      skillsClient: makeUnusedSkillsClient(),
      env: {},
    });

    await expect(
      adapter.resolve({ canonicalId: "@acme/leak" })
    ).rejects.toMatchObject({ code: "REGISTRY_UNAVAILABLE" });
    expect(requests).toBe(1);
  });

  it("does not forward Aify auth headers to a cross-origin item detail", async () => {
    const seen: { url: string; authorization: string | null }[] = [];
    const fetchFn: RegistryFetchFn = (input, init) => {
      const url = requestUrl(input);
      seen.push({
        url,
        authorization: new Headers(init?.headers).get("authorization"),
      });
      if (url === "https://acme.example/registry.json") {
        return Promise.resolve(
          Response.json({
            items: [
              {
                name: "remote-skill",
                kind: "skill",
                url: "https://cdn.example/skill.json",
              },
            ],
          })
        );
      }
      if (url === "https://cdn.example/skill.json") {
        return Promise.resolve(
          Response.json({
            name: "remote-skill",
            kind: "skill",
            version: "1.0.0",
            files: {
              "SKILL.md":
                "---\nname: remote-skill\ndescription: Remote\n---\n# Remote\n",
            },
          })
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };
    const adapter = createAifyJsonAdapter({
      source: makeStoredSource({
        namespace: "@acme",
        adapterKind: "aify-json",
        url: "https://acme.example/registry.json",
        authHeaders: { Authorization: `Bearer ${ph("ACME_TOKEN")}` },
      }),
      cache: createRegistryIndexCache({
        cacheDir: makeTempDir("aify-detail-auth-cache-"),
      }),
      fetch: fetchFn,
      git: makeUnusedGit(),
      runtimeProbe: makeProbe([]),
      skillsClient: makeUnusedSkillsClient(),
      env: { ACME_TOKEN: "top-secret-token" },
    });

    const resolved = await adapter.resolve({
      canonicalId: "@acme/remote-skill",
    });
    await resolved.materialize(makeTempDir("aify-detail-auth-stage-"));

    expect(seen).toStrictEqual([
      {
        url: "https://acme.example/registry.json",
        authorization: "Bearer top-secret-token",
      },
      { url: "https://cdn.example/skill.json", authorization: null },
    ]);
  });

  it("rejects direct Git URLs and Aify releases with embedded credentials", async () => {
    const directAdapter = createDirectSourceAdapter({
      source: makeStoredSource({
        namespace: "@creds",
        adapterKind: "direct-source",
        url: "https://user:secret@github.com/acme/repo.git",
        config: { directMode: "git" },
      }),
      cache: createRegistryIndexCache({
        cacheDir: makeTempDir("aify-direct-creds-cache-"),
      }),
      fetch: globalThis.fetch,
      git: makeUnusedGit(),
      runtimeProbe: makeProbe([]),
      skillsClient: makeUnusedSkillsClient(),
      env: {},
    });
    await expect(
      directAdapter.resolve({ canonicalId: "@creds/repo" })
    ).rejects.toMatchObject({ code: "REGISTRY_AUTH_INVALID" });
    await expect(directAdapter.discover({})).rejects.toMatchObject({
      code: "REGISTRY_AUTH_INVALID",
    });

    const aifyAdapter = createAifyJsonAdapter({
      source: makeStoredSource({
        namespace: "@acme",
        adapterKind: "aify-json",
        url: "https://acme.example/registry.json",
      }),
      cache: createRegistryIndexCache({
        cacheDir: makeTempDir("aify-git-creds-cache-"),
      }),
      fetch: (input) => {
        const url = requestUrl(input);
        if (url === "https://acme.example/registry.json") {
          return Promise.resolve(
            Response.json({
              items: [
                {
                  name: "git-pack",
                  kind: "plugin",
                  version: "1.0.0",
                  git: {
                    url: "https://user:secret@github.com/acme/repo.git",
                    commitSha: "a".repeat(40),
                  },
                },
              ],
            })
          );
        }
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      },
      git: makeUnusedGit(),
      runtimeProbe: makeProbe([]),
      skillsClient: makeUnusedSkillsClient(),
      env: {},
    });
    await expect(
      aifyAdapter.resolve({ canonicalId: "@acme/git-pack" })
    ).rejects.toMatchObject({ code: "REGISTRY_AUTH_INVALID" });
  });
});
