import { describe, expect, test } from "vitest";

import {
  capabilityOriginSchema,
  capabilityScopeSchema,
  compareSemver,
  hasPhase1RunnableCapabilities,
  installRecordSchema,
  isValidPluginName,
  validateAgentPluginManifest,
  validateAifyPluginManifest,
} from "../src/plugin";

describe("plugin domain primitives", () => {
  test("validates CapabilityOrigin and CapabilityScope enums", () => {
    expect(
      ["builtin", "host", "registry", "plugin"].map((v) =>
        capabilityOriginSchema.parse(v)
      )
    ).toStrictEqual(["builtin", "host", "registry", "plugin"]);
    expect(capabilityOriginSchema.safeParse("marketplace").success).toBeFalsy();

    expect(
      ["operator", "bot", "project"].map((v) => capabilityScopeSchema.parse(v))
    ).toStrictEqual(["operator", "bot", "project"]);
    expect(capabilityScopeSchema.safeParse("global").success).toBeFalsy();
  });

  test("enforces Plugin name grammar (1-64 chars, no -- or ..)", () => {
    const valid = ["a", "github-suite.v1", "a".repeat(64)];
    const invalid = [
      "",
      "a".repeat(65),
      "BadName",
      "-leading",
      "trailing.",
      "bad--double-dash",
      "bad..double-dot",
      "bad_underscore",
    ];
    expect(valid.every(isValidPluginName)).toBeTruthy();
    expect(invalid.some(isValidPluginName)).toBeFalsy();
  });

  test("compares SemVer strings including ASCII prerelease order", () => {
    expect([
      compareSemver("1.2.3", "1.2.3"),
      Math.sign(compareSemver("1.2.4", "1.2.3")),
      Math.sign(compareSemver("1.10.0", "1.2.0")),
      Math.sign(compareSemver("0.1.0-beta.1", "0.1.0")),
      Math.sign(compareSemver("1.0.0-B", "1.0.0-a")),
    ]).toStrictEqual([0, 1, 1, -1, -1]);
  });

  test("validates InstallRecord schema with three-way separation fields", () => {
    const parsed = installRecordSchema.parse({
      installId: "00000000-0000-4000-8000-000000000001",
      canonicalId: "local/demo-plugin",
      kind: "plugin",
      format: "aify-native",
      source: { kind: "local", locator: "/tmp/demo-plugin" },
      pin: { version: "1.0.0" },
      activeRevision: "local",
      previousRevision: null,
      installMode: "local-link",
      localPath: "/tmp/demo-plugin",
      runtimeName: null,
      enabled: true,
      defaultForAllBots: true,
      disabledComponents: [],
      installedBy: "operator",
      dependents: [],
      status: "active",
      errorSummary: null,
      installedAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    });

    expect(parsed).toMatchObject({
      canonicalId: "local/demo-plugin",
      installMode: "local-link",
    });
  });
});

describe(validateAifyPluginManifest, () => {
  test("parses a valid v1 manifest with Phase 1 and Phase 2 reserved fields", () => {
    const result = validateAifyPluginManifest(
      {
        manifestVersion: 1,
        name: "github-suite",
        version: "1.2.0",
        displayName: "GitHub Suite",
        description: "Issues and PR tools",
        minHostVersion: "0.0.1",
        skills: "./skills",
        mcp: "./mcp.json",
        hooks: "./hooks.json",
        config: {
          apiUrl: {
            type: "string",
            format: "url",
            default: "https://api.github.com",
          },
          token: {
            type: "string",
            secret: true,
            required: true,
          },
          mode: {
            type: "enum",
            values: ["read", "write"],
            default: "read",
          },
        },
        registryDependencies: {
          "@mcp/github": "^1.0.0",
        },
        themes: [
          {
            id: "midnight",
            displayName: "Midnight",
            modes: ["dark"],
            file: "./themes/midnight.css",
          },
        ],
        ui: {
          toolViews: [
            {
              id: "pr-card",
              title: "PR Card",
              server: "github",
              tools: ["get_pr"],
              entry: "./ui/pr/index.html",
            },
          ],
          panelTabs: [
            {
              id: "issues",
              title: "Issues",
              entry: "./ui/issues/index.html",
            },
          ],
          pages: [
            {
              id: "dashboard",
              title: "Dashboard",
              entry: "./ui/dashboard/index.html",
            },
          ],
        },
        templates: {
          bots: ["./templates/bots/reviewer.md"],
          automations: ["./templates/automations/triage.md"],
        },
      },
      { currentHostVersion: "0.1.0" }
    );

    expect(result).toMatchObject({
      ok: true,
      hasPhase2Declarations: true,
      manifest: { name: "github-suite" },
    });
    if (!result.ok) {
      return;
    }
    expect({
      themes: result.manifest.themes?.length,
      pages: result.manifest.ui?.pages?.length,
      bots: result.manifest.templates?.bots?.length,
      phase1: hasPhase1RunnableCapabilities(result.manifest),
    }).toStrictEqual({ themes: 1, pages: 1, bots: 1, phase1: true });
  });

  test("rejects higher manifestVersion with upgrade guidance", () => {
    const result = validateAifyPluginManifest({
      manifestVersion: 2,
      name: "future-plugin",
      version: "1.0.0",
    });

    expect(result).toMatchObject({
      ok: false,
      errors: [
        expect.objectContaining({ code: "UNSUPPORTED_MANIFEST_VERSION" }),
      ],
    });
  });

  test("rejects minHostVersion higher than currentHostVersion", () => {
    const result = validateAifyPluginManifest(
      {
        manifestVersion: 1,
        name: "needs-new-host",
        version: "1.0.0",
        minHostVersion: "2.0.0",
      },
      { currentHostVersion: "0.1.0" }
    );

    expect(result).toMatchObject({
      ok: false,
      errors: [expect.objectContaining({ code: "HOST_VERSION_TOO_LOW" })],
    });
  });

  test("warns and skips unknown top-level keys and reserved hostModules under v1", () => {
    const result = validateAifyPluginManifest({
      manifestVersion: 1,
      name: "forward-compat",
      version: "1.0.0",
      skills: "./skills",
      futureExperiment: { enabled: true },
      hostModules: { memory: "./mem.js" },
    });

    expect(result).toMatchObject({ ok: true, hasHostModules: true });
    expect(result.warnings.map((w) => w.code)).toStrictEqual(
      expect.arrayContaining([
        "UNKNOWN_TOP_LEVEL_KEY",
        "RESERVED_HOST_MODULES_SKIPPED",
      ])
    );
  });

  test("identifies packages with only hostModules or Phase 2 declarations as lacking Phase 1 runnable capabilities", () => {
    const themeOnly = validateAifyPluginManifest({
      manifestVersion: 1,
      name: "theme-only",
      version: "1.0.0",
      themes: [
        {
          id: "solar",
          displayName: "Solar",
          modes: ["light"],
          file: "./themes/solar.css",
        },
      ],
    });
    const hostModulesOnly = validateAifyPluginManifest({
      manifestVersion: 1,
      name: "kernel-mod",
      version: "1.0.0",
      hostModules: { sandbox: "./custom.js" },
    });

    expect([
      themeOnly.ok && hasPhase1RunnableCapabilities(themeOnly.manifest),
      hostModulesOnly.ok &&
        hasPhase1RunnableCapabilities(hostModulesOnly.manifest),
    ]).toStrictEqual([false, false]);
  });

  test("rejects non-./ and traversing paths in offline static validation", () => {
    const absMcp = validateAifyPluginManifest({
      manifestVersion: 1,
      name: "bad-abs",
      version: "1.0.0",
      mcp: "/etc/passwd",
    });
    const escapeTheme = validateAifyPluginManifest({
      manifestVersion: 1,
      name: "bad-theme",
      version: "1.0.0",
      skills: "./skills",
      themes: [
        {
          id: "t",
          displayName: "T",
          modes: ["dark"],
          file: "./themes/../../outside.css",
        },
      ],
    });
    const badUi = validateAifyPluginManifest({
      manifestVersion: 1,
      name: "bad-ui",
      version: "1.0.0",
      skills: "./skills",
      ui: {
        pages: [{ id: "p", title: "P", entry: "http://evil.example/app" }],
      },
    });
    expect([absMcp.ok, escapeTheme.ok, badUi.ok]).toStrictEqual([
      false,
      false,
      false,
    ]);
  });
});

describe(validateAgentPluginManifest, () => {
  test("losslessly adapts agent-plugins.org 1.1.0 plugin.json including hook timeout seconds offline", () => {
    const result = validateAgentPluginManifest({
      $schema: "https://agent-plugins.org/schemas/v1.1.0/plugin.json",
      name: "ext-tools",
      version: "1.1.0",
      displayName: "Ext Tools",
      description: "Community plugin",
      author: "Alice",
      license: "MIT",
      homepage: "https://example.com/ext",
      repository: { url: "https://github.com/example/ext" },
      keywords: ["git", "review"],
      skills: ["./skills/one", "./skills/two"],
      mcp: {
        docs: {
          type: "http",
          url: "https://docs.example.com/mcp",
        },
      },
      hooks: {
        PreToolUse: [{ command: "node", args: ["guard.mjs"], timeout: 15 }],
      },
    });

    expect(result).toStrictEqual({
      ok: true,
      schemaVersion: "1.1.0",
      manifest: {
        manifestVersion: 1,
        name: "ext-tools",
        version: "1.1.0",
        displayName: "Ext Tools",
        description: "Community plugin",
        author: { name: "Alice" },
        license: "MIT",
        homepage: "https://example.com/ext",
        repository: "https://github.com/example/ext",
        keywords: ["git", "review"],
        skills: ["./skills/one", "./skills/two"],
        mcp: {
          docs: {
            type: "http",
            url: "https://docs.example.com/mcp",
          },
        },
        hooks: {
          PreToolUse: [
            {
              command: "node",
              args: ["guard.mjs"],
              timeoutMs: 15_000,
            },
          ],
        },
      },
      warnings: [],
    });
  });

  test("differentiates agent-plugins.org 1.0.0 schema by ignoring 1.1.0 hooks with a warning", () => {
    const result = validateAgentPluginManifest({
      $schema: "https://agent-plugins.org/schemas/v1.0.0/plugin.json",
      name: "legacy-v1",
      version: "1.0.0",
      hooks: { PreToolUse: [{ command: "node" }] },
    });

    expect(result).toMatchObject({
      ok: true,
      schemaVersion: "1.0.0",
      warnings: [
        expect.objectContaining({
          code: "UNKNOWN_TOP_LEVEL_KEY",
          key: "hooks",
        }),
      ],
    });
    expect(result.ok && result.manifest.hooks).toBeUndefined();
  });

  test("rejects unsupported future agent-plugins.org $schema version offline", () => {
    const result = validateAgentPluginManifest({
      $schema: "https://agent-plugins.org/schemas/v2.0.0/plugin.json",
      name: "future-ext",
      version: "2.0.0",
    });

    expect(result).toMatchObject({
      ok: false,
      errors: [expect.objectContaining({ code: "UNSUPPORTED_SCHEMA_VERSION" })],
    });
  });
});
