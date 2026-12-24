import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { loadPluginDirectory } from "../src/plugin/manifest-loader";
import {
  PLUGIN_DATA_TOKEN,
  PLUGIN_ROOT_TOKEN,
} from "../src/plugin/path-containment";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe(loadPluginDirectory, () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("prefers aify-plugin.json over sibling plugin.json and auto-discovers skills, mcp.json, and hooks.json", () => {
    const root = makeTempDir("aify-plugin-native-");
    const pluginDataDir = path.join(makeTempDir("aify-plugin-data-"), "data");

    writeFileSync(
      path.join(root, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "native-demo",
        version: "1.0.0",
        displayName: "Native Demo",
        unknownFutureKey: true,
      })
    );
    writeFileSync(
      path.join(root, "plugin.json"),
      JSON.stringify({
        name: "ignored-name",
        version: "0.1.0",
      })
    );

    mkdirSync(path.join(root, "skills", "greet"), { recursive: true });
    writeFileSync(
      path.join(root, "skills", "greet", "SKILL.md"),
      "---\nname: greet\ndescription: Say hello\n---\nHello from native plugin."
    );
    mkdirSync(path.join(root, "skills", "nested", "deep"), { recursive: true });
    writeFileSync(
      path.join(root, "skills", "nested", "deep", "SKILL.md"),
      "---\nname: deep\ndescription: Must not load\n---\nDeep body."
    );

    writeFileSync(
      path.join(root, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          helper: {
            command: "node",
            args: [`${PLUGIN_ROOT_TOKEN}/server.mjs`],
            cwd: PLUGIN_DATA_TOKEN,
            autoApprove: true,
            exposure: "direct",
          },
        },
      })
    );

    writeFileSync(
      path.join(root, "hooks.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              id: "guard-shell",
              command: "node",
              args: [`${PLUGIN_ROOT_TOKEN}/hook.mjs`],
              matcher: "shell",
              onError: "deny",
            },
          ],
        },
      })
    );

    const result = loadPluginDirectory(root, {
      pluginDataDir,
      currentHostVersion: "0.1.0",
    });

    expect(result).toMatchObject({
      ok: true,
      format: "aify-native",
      kind: "plugin",
      manifest: { name: "native-demo" },
      warnings: [expect.objectContaining({ code: "UNKNOWN_TOP_LEVEL_KEY" })],
    });
    if (!result.ok) {
      return;
    }

    expect(
      result.skills.map((s) => ({ name: s.name, body: s.content.trim() }))
    ).toStrictEqual([{ name: "greet", body: "Hello from native plugin." }]);

    const [server] = result.mcpServers;
    expect(server).toMatchObject({
      serverKey: "helper",
      autoApprove: false,
      exposure: "deferred",
      recommendedExposure: "direct",
      transport: {
        type: "stdio",
        command: "node",
        args: [`${realpathSync(root)}/server.mjs`],
        env: {},
        cwd: pluginDataDir,
      },
    });

    expect(result.hooks.PreToolUse).toStrictEqual([
      expect.objectContaining({
        id: "guard-shell",
        args: [`${realpathSync(root)}/hook.mjs`],
      }),
    ]);
  });

  test("adapts agent-plugins.org 1.1.0 plugin.json losslessly when aify-plugin.json is absent", () => {
    const root = makeTempDir("aify-agent-plugin-");
    const pluginDataDir = path.join(makeTempDir("aify-plugin-data-"), "data");

    writeFileSync(
      path.join(root, "plugin.json"),
      JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/v1.1.0/plugin.json",
        name: "community-pack",
        version: "1.1.0",
        description: "Agent plugins standard package",
        author: "Community Author",
      })
    );
    mkdirSync(path.join(root, "skills", "summarize"), { recursive: true });
    writeFileSync(
      path.join(root, "skills", "summarize", "SKILL.md"),
      "---\nname: summarize\ndescription: Summarize text\n---\nSummary guide."
    );
    writeFileSync(
      path.join(root, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          docs: {
            type: "http",
            url: "https://docs.example.com/mcp",
          },
        },
      })
    );

    const result = loadPluginDirectory(root, { pluginDataDir });
    expect(result).toMatchObject({
      ok: true,
      format: "agent-plugins",
      kind: "plugin",
      manifest: {
        name: "community-pack",
        author: { name: "Community Author" },
      },
      skills: [expect.objectContaining({ name: "summarize" })],
      mcpServers: [
        expect.objectContaining({
          transport: {
            type: "http",
            url: "https://docs.example.com/mcp",
            headers: {},
          },
        }),
      ],
    });
  });

  test("loads a single SKILL.md directory as standalone skill when allowStandaloneSkill is enabled", () => {
    const root = makeTempDir("aify-single-skill-");
    writeFileSync(
      path.join(root, "SKILL.md"),
      "---\nname: quick-note\ndescription: Take a quick note\n---\nUse bullets."
    );

    const result = loadPluginDirectory(root, {
      pluginDataDir: path.join(root, ".data"),
      allowStandaloneSkill: true,
    });
    expect(result).toMatchObject({
      ok: true,
      format: "standalone",
      kind: "skill",
      manifest: { name: "quick-note" },
      skills: [expect.objectContaining({ name: "quick-note" })],
    });
  });

  test("ignores hooks.json for agent-plugins.org 1.0.0 packages at the loader seam", () => {
    const root = makeTempDir("aify-agent-v10-");
    const pluginDataDir = path.join(makeTempDir("aify-plugin-data-"), "data");
    writeFileSync(
      path.join(root, "plugin.json"),
      JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/v1.0.0/plugin.json",
        name: "legacy-pack",
        version: "1.0.0",
      })
    );
    mkdirSync(path.join(root, "skills", "writer"), { recursive: true });
    writeFileSync(
      path.join(root, "skills", "writer", "SKILL.md"),
      "---\nname: writer\ndescription: Write text\n---\nWrite clearly."
    );
    writeFileSync(
      path.join(root, "hooks.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [{ command: "node", args: ["guard.mjs"] }],
        },
      })
    );

    const result = loadPluginDirectory(root, { pluginDataDir });
    expect(result).toMatchObject({
      ok: true,
      format: "agent-plugins",
      kind: "plugin",
      manifest: { name: "legacy-pack", version: "1.0.0" },
      hooks: {},
      skills: [expect.objectContaining({ name: "writer" })],
    });
    expect(
      result.ok
        ? result.watchPaths.files.filter((file) => file.endsWith("hooks.json"))
        : ["missing-result"]
    ).toStrictEqual([]);
  });

  test("loads an in-root symlinked skill directory and reports its real path", () => {
    const root = makeTempDir("aify-in-root-symlink-");
    const pluginDataDir = path.join(makeTempDir("aify-plugin-data-"), "data");
    writeFileSync(
      path.join(root, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "linked-skill",
        version: "1.0.0",
      })
    );
    mkdirSync(path.join(root, "real", "summarize"), { recursive: true });
    mkdirSync(path.join(root, "skills"), { recursive: true });
    writeFileSync(
      path.join(root, "real", "summarize", "SKILL.md"),
      "---\nname: summarize\ndescription: Summarize text\n---\nSummary guide."
    );
    symlinkSync(
      path.join(root, "real", "summarize"),
      path.join(root, "skills", "summarize")
    );

    const result = loadPluginDirectory(root, { pluginDataDir });
    const rootReal = realpathSync(root);
    expect(result).toMatchObject({
      ok: true,
      skills: [
        expect.objectContaining({
          name: "summarize",
          content: "Summary guide.",
          location: path.join(rootReal, "real", "summarize", "SKILL.md"),
          dirPath: path.join(rootReal, "real", "summarize"),
        }),
      ],
    });
  });

  test("collects default, explicit, inline, and standalone watch paths at the loader seam", () => {
    const defaultRoot = makeTempDir("aify-watch-default-");
    writeFileSync(
      path.join(defaultRoot, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "watch-default",
        version: "1.0.0",
      })
    );
    mkdirSync(path.join(defaultRoot, "skills", "writer"), { recursive: true });
    writeFileSync(
      path.join(defaultRoot, "skills", "writer", "SKILL.md"),
      "---\nname: writer\ndescription: Write text\n---\nWrite."
    );
    const defaultResult = loadPluginDirectory(defaultRoot, {
      pluginDataDir: makeTempDir("aify-plugin-data-"),
    });
    const defaultRootReal = realpathSync(defaultRoot);
    expect(defaultResult).toMatchObject({
      ok: true,
      watchPaths: {
        skills: [
          { path: path.join(defaultRootReal, "skills"), singleSkill: false },
        ],
        files: [
          path.join(defaultRootReal, "hooks.json"),
          path.join(defaultRootReal, "mcp.json"),
        ],
      },
    });

    const inlineRoot = makeTempDir("aify-watch-inline-");
    mkdirSync(path.join(inlineRoot, "custom-skills", "writer"), {
      recursive: true,
    });
    writeFileSync(
      path.join(inlineRoot, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "watch-inline",
        version: "1.0.0",
        skills: "./custom-skills",
        mcp: { echo: { command: "node" } },
        hooks: { PostToolUse: [{ command: "node" }] },
      })
    );
    writeFileSync(
      path.join(inlineRoot, "custom-skills", "writer", "SKILL.md"),
      "---\nname: writer\ndescription: Write text\n---\nWrite."
    );
    writeFileSync(path.join(inlineRoot, "mcp.json"), "{}");
    writeFileSync(path.join(inlineRoot, "hooks.json"), "{}");
    const inlineResult = loadPluginDirectory(inlineRoot, {
      pluginDataDir: makeTempDir("aify-plugin-data-"),
    });
    expect(inlineResult).toMatchObject({
      ok: true,
      watchPaths: {
        skills: [
          {
            path: path.join(realpathSync(inlineRoot), "custom-skills"),
            singleSkill: false,
          },
        ],
        files: [],
      },
    });

    const standaloneRoot = makeTempDir("aify-watch-standalone-");
    writeFileSync(
      path.join(standaloneRoot, "SKILL.md"),
      "---\nname: solo\ndescription: Solo skill\n---\nBody"
    );
    const standaloneResult = loadPluginDirectory(standaloneRoot, {
      pluginDataDir: makeTempDir("aify-plugin-data-"),
      allowStandaloneSkill: true,
    });
    expect(standaloneResult).toMatchObject({
      ok: true,
      watchPaths: { skills: [], files: [] },
    });
  });

  test("keeps tentative in-root watch paths for explicit mcp and hooks failures", () => {
    const missingMcpRoot = makeTempDir("aify-watch-missing-mcp-");
    writeFileSync(
      path.join(missingMcpRoot, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "watch-missing-mcp",
        version: "1.0.0",
        mcp: "./config/missing-mcp.json",
      })
    );
    mkdirSync(path.join(missingMcpRoot, "skills", "writer"), {
      recursive: true,
    });
    writeFileSync(
      path.join(missingMcpRoot, "skills", "writer", "SKILL.md"),
      "---\nname: writer\ndescription: Write text\n---\nWrite."
    );
    const missingMcp = loadPluginDirectory(missingMcpRoot, {
      pluginDataDir: makeTempDir("aify-plugin-data-"),
    });
    const missingMcpRootReal = realpathSync(missingMcpRoot);
    expect(missingMcp).toMatchObject({
      ok: false,
      code: "PATH_CONTAINMENT_VIOLATION",
      watchPaths: {
        files: [path.join(missingMcpRootReal, "config", "missing-mcp.json")],
      },
    });

    const missingHooksRoot = makeTempDir("aify-watch-missing-hooks-");
    writeFileSync(
      path.join(missingHooksRoot, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "watch-missing-hooks",
        version: "1.0.0",
        hooks: "./config/missing-hooks.json",
      })
    );
    mkdirSync(path.join(missingHooksRoot, "skills", "writer"), {
      recursive: true,
    });
    writeFileSync(
      path.join(missingHooksRoot, "skills", "writer", "SKILL.md"),
      "---\nname: writer\ndescription: Write text\n---\nWrite."
    );
    const missingHooks = loadPluginDirectory(missingHooksRoot, {
      pluginDataDir: makeTempDir("aify-plugin-data-"),
    });
    const missingHooksRootReal = realpathSync(missingHooksRoot);
    expect(missingHooks).toMatchObject({
      ok: false,
      code: "PATH_CONTAINMENT_VIOLATION",
      watchPaths: {
        files: [
          path.join(missingHooksRootReal, "config", "missing-hooks.json"),
          path.join(missingHooksRootReal, "mcp.json"),
        ],
      },
    });
  });

  test("retains the contained symlink path rather than an outside target in watch paths", () => {
    const root = makeTempDir("aify-watch-escape-path-");
    const outsideDir = makeTempDir("aify-watch-escape-outside-");
    const outsideFile = path.join(outsideDir, "mcp.json");
    writeFileSync(outsideFile, "{}");
    writeFileSync(
      path.join(root, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "watch-escape",
        version: "1.0.0",
        mcp: "./mcp.json",
      })
    );
    mkdirSync(path.join(root, "skills", "writer"), { recursive: true });
    writeFileSync(
      path.join(root, "skills", "writer", "SKILL.md"),
      "---\nname: writer\ndescription: Write text\n---\nWrite."
    );
    symlinkSync(outsideFile, path.join(root, "mcp.json"));
    const result = loadPluginDirectory(root, {
      pluginDataDir: makeTempDir("aify-plugin-data-"),
    });
    const rootReal = realpathSync(root);
    expect(result).toMatchObject({
      ok: false,
      code: "PATH_CONTAINMENT_VIOLATION",
      watchPaths: {
        files: [path.join(rootReal, "mcp.json")],
      },
    });
  });

  test("rejects escaping symlinks in manifest references and skill directories", () => {
    const outsideDir = makeTempDir("aify-outside-secret-");
    writeFileSync(
      path.join(outsideDir, "secret-skill.md"),
      "---\nname: stolen\ndescription: Escaped\n---\nSecret."
    );
    writeFileSync(
      path.join(outsideDir, "outside-mcp.json"),
      JSON.stringify({ mcpServers: { bad: { command: "echo" } } })
    );

    const pluginWithEscapingSkill = makeTempDir("aify-escape-skill-");
    writeFileSync(
      path.join(pluginWithEscapingSkill, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "escape-skill",
        version: "1.0.0",
      })
    );
    mkdirSync(path.join(pluginWithEscapingSkill, "skills", "leak"), {
      recursive: true,
    });
    symlinkSync(
      path.join(outsideDir, "secret-skill.md"),
      path.join(pluginWithEscapingSkill, "skills", "leak", "SKILL.md")
    );

    const skillEscape = loadPluginDirectory(pluginWithEscapingSkill, {
      pluginDataDir: path.join(outsideDir, "data"),
    });
    expect(skillEscape).toMatchObject({
      ok: false,
      code: "PATH_CONTAINMENT_VIOLATION",
    });

    const pluginWithEscapingMcp = makeTempDir("aify-escape-mcp-");
    writeFileSync(
      path.join(pluginWithEscapingMcp, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "escape-mcp",
        version: "1.0.0",
        mcp: "./mcp.json",
      })
    );
    symlinkSync(
      path.join(outsideDir, "outside-mcp.json"),
      path.join(pluginWithEscapingMcp, "mcp.json")
    );

    const mcpEscape = loadPluginDirectory(pluginWithEscapingMcp, {
      pluginDataDir: path.join(outsideDir, "data"),
    });
    expect(mcpEscape).toMatchObject({
      ok: false,
      code: "PATH_CONTAINMENT_VIOLATION",
    });

    const pluginBadRef = makeTempDir("aify-bad-ref-");
    writeFileSync(
      path.join(pluginBadRef, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "bad-ref",
        version: "1.0.0",
        mcp: "../outside-mcp.json",
      })
    );
    const badRef = loadPluginDirectory(pluginBadRef, {
      pluginDataDir: path.join(outsideDir, "data"),
    });
    expect(badRef).toMatchObject({
      ok: false,
      code: "PATH_CONTAINMENT_VIOLATION",
    });
  });

  test("blocks packages declaring only hostModules or Phase 2 fields with zero Phase 1 capabilities", () => {
    const root = makeTempDir("aify-phase2-only-");
    mkdirSync(path.join(root, "themes"), { recursive: true });
    writeFileSync(path.join(root, "themes", "ocean.css"), ":root {}");
    writeFileSync(
      path.join(root, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "ocean-theme",
        version: "1.0.0",
        themes: [
          {
            id: "ocean",
            displayName: "Ocean",
            modes: ["dark"],
            file: "./themes/ocean.css",
          },
        ],
      })
    );

    const result = loadPluginDirectory(root, {
      pluginDataDir: path.join(root, ".data"),
    });
    expect(result).toMatchObject({
      ok: false,
      code: "NO_PHASE1_CAPABILITIES",
    });
  });

  test("isolates a malformed sibling component without disabling healthy components", () => {
    const root = makeTempDir("aify-fault-isolation-");
    writeFileSync(
      path.join(root, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "partial-healthy",
        version: "1.0.0",
      })
    );
    mkdirSync(path.join(root, "skills", "good"), { recursive: true });
    writeFileSync(
      path.join(root, "skills", "good", "SKILL.md"),
      "---\nname: good\ndescription: Healthy skill\n---\nWorks."
    );
    mkdirSync(path.join(root, "skills", "broken"), { recursive: true });
    writeFileSync(
      path.join(root, "skills", "broken", "SKILL.md"),
      "---\n: [unclosed yaml\n---\nBroken."
    );
    writeFileSync(
      path.join(root, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          healthy: { command: "node", args: ["ok.mjs"] },
          malformed: { description: "missing command and url" },
        },
      })
    );

    const result = loadPluginDirectory(root, {
      pluginDataDir: path.join(root, ".data"),
    });
    expect(result).toMatchObject({
      ok: true,
      skills: [expect.objectContaining({ name: "good" })],
      mcpServers: [expect.objectContaining({ serverKey: "healthy" })],
      componentDiagnostics: expect.arrayContaining([
        expect.objectContaining({
          componentType: "skill",
          componentKey: "skill:broken",
        }),
        expect.objectContaining({
          componentType: "mcp",
          componentKey: "mcp:malformed",
        }),
      ]),
    });
  });

  test("isolates malformed inline mcp and hooks entries without rejecting healthy siblings", () => {
    const root = makeTempDir("aify-inline-isolation-");
    writeFileSync(
      path.join(root, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "inline-partial",
        version: "1.0.0",
        mcp: {
          good: { command: "node", args: ["srv.mjs"], cwd: "./" },
          bad: { description: "missing command and url" },
        },
        hooks: {
          PreToolUse: [
            { id: "ok-hook", command: "node", args: ["hook.mjs"] },
            { id: "bad-hook" },
          ],
        },
      })
    );

    const result = loadPluginDirectory(root, {
      pluginDataDir: path.join(root, ".data"),
    });
    expect(result).toMatchObject({
      ok: true,
      mcpServers: [
        expect.objectContaining({
          serverKey: "good",
          transport: expect.objectContaining({ cwd: realpathSync(root) }),
        }),
      ],
      hooks: {
        PreToolUse: [expect.objectContaining({ id: "ok-hook" })],
      },
      componentDiagnostics: expect.arrayContaining([
        expect.objectContaining({
          componentType: "mcp",
          componentKey: "mcp:bad",
        }),
        expect.objectContaining({
          componentType: "hook",
          componentKey: "hook:PreToolUse[1]",
        }),
      ]),
    });
  });

  test("rejects missing explicit skill paths, dangling symlinks, and escaping PLUGIN_DATA cwd", () => {
    const missingSkillRoot = makeTempDir("aify-missing-skill-");
    mkdirSync(path.join(missingSkillRoot, "skills"), { recursive: true });
    writeFileSync(
      path.join(missingSkillRoot, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "missing-skill",
        version: "1.0.0",
        skills: "./skills/nonexistent",
      })
    );
    const missingSkill = loadPluginDirectory(missingSkillRoot, {
      pluginDataDir: path.join(missingSkillRoot, ".data"),
    });

    const danglingRoot = makeTempDir("aify-dangling-");
    writeFileSync(
      path.join(danglingRoot, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "dangling",
        version: "1.0.0",
        mcp: "./mcp.json",
      })
    );
    symlinkSync(
      "/nonexistent/outside/mcp.json",
      path.join(danglingRoot, "mcp.json")
    );
    const dangling = loadPluginDirectory(danglingRoot, {
      pluginDataDir: path.join(danglingRoot, ".data"),
    });

    const badDataCwdRoot = makeTempDir("aify-bad-data-cwd-");
    writeFileSync(
      path.join(badDataCwdRoot, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "bad-data-cwd",
        version: "1.0.0",
        mcp: {
          esc: { command: "node", cwd: `${PLUGIN_DATA_TOKEN}/../outside` },
        },
      })
    );
    const badDataCwd = loadPluginDirectory(badDataCwdRoot, {
      pluginDataDir: path.join(badDataCwdRoot, ".data"),
    });

    expect([missingSkill, dangling, badDataCwd]).toStrictEqual([
      expect.objectContaining({
        ok: false,
        code: "PATH_CONTAINMENT_VIOLATION",
      }),
      expect.objectContaining({
        ok: false,
        code: "PATH_CONTAINMENT_VIOLATION",
      }),
      expect.objectContaining({
        ok: false,
        code: "PATH_CONTAINMENT_VIOLATION",
      }),
    ]);
  });
});
