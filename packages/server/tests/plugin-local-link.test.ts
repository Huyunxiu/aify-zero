import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  AgentSession,
  createSessionAgent,
  SkillExtension,
} from "@workspace/agent";
import type { McpConnectionHandle, McpServerConfig } from "@workspace/agent";
import { mcp_credential_table } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";

import { SqliteMcpCredentialStore } from "../src/mcp/credentials";
import { createLocalLinkWatcher } from "../src/plugin/local-link-watcher";
import {
  PLUGIN_DATA_TOKEN,
  PLUGIN_ROOT_TOKEN,
} from "../src/plugin/path-containment";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const tempDirs: string[] = [];
const servers: TestServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function waitFor(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 3000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 30);
    });
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
}

function oauthMcpBody(url: string): string {
  return JSON.stringify({
    mcpServers: {
      api: {
        type: "http",
        url,
        auth: { type: "oauth" },
      },
    },
  });
}

function createFakeMcpConnection(
  log: { event: "connect" | "close"; server: McpServerConfig }[]
) {
  return (server: McpServerConfig): McpConnectionHandle => {
    log.push({ event: "connect", server });
    return {
      listTools: () => Promise.resolve([]),
      callTool: () =>
        Promise.resolve({
          content: [{ type: "text", text: "ok" }],
          isError: false,
        }),
      close: () => {
        log.push({ event: "close", server });
        return Promise.resolve();
      },
    };
  };
}

async function configureDefaultModel(server: TestServer): Promise<void> {
  await server.client.setting.update({
    providers: [
      {
        id: "test-provider",
        name: "Test Provider",
        protocol: "chat-completions",
        baseURL: "https://api.example.com/v1",
        apiKey: "sk-test-key",
        active: true,
        models: [
          {
            id: "test-model",
            name: "Test Model",
            active: true,
          },
        ],
      },
    ],
    defaultModel: { providerId: "test-provider", modelId: "test-model" },
  });
}

async function resolveLoadedSkillNames(
  server: TestServer,
  sessionId: string
): Promise<Map<string, string>> {
  const host = await server.runtime.resolveSessionHost({
    sessionId,
    botId: "default",
    model: { providerId: "test-provider", modelId: "test-model" },
  });
  const skillExt = host.extensions?.find(
    (ext): ext is SkillExtension => ext instanceof SkillExtension
  );
  if (!skillExt) {
    throw new Error("SkillExtension was not mounted in Host Assembly.");
  }

  const agent = await createSessionAgent({
    ...host,
    enabledToolGroups: {
      files: true,
      shell: false,
      web: false,
      jobs: false,
      timers: false,
      subagent: false,
    },
    sessionId,
    store: server.runtime.store,
    session: new AgentSession({ turns: [] }),
    model: host.model ?? {
      ref: { providerId: "test-provider", modelId: "test-model" },
    },
    approvalPolicy: "edit",
  });
  const map = new Map<string, string>();
  try {
    for (const skill of skillExt.manager.listUserAvailableSkills()) {
      map.set(skill.name, skill.content.trim());
    }
  } finally {
    await agent.dispose();
  }
  return map;
}

describe("local-link plugins, three-way separation, and hot reload", () => {
  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("mounts native aify-plugin.json, agent-plugins.org plugin.json, and standalone SKILL.md while rejecting escaping symlinks", async () => {
    const mcpLog: {
      event: "connect" | "close";
      server: McpServerConfig;
    }[] = [];
    const server = await createTestServer("aify-plugin-local-link-", {
      skillHomeDir: makeTempDir("aify-home-"),
      createMcpConnection: createFakeMcpConnection(mcpLog),
    });
    servers.push(server);
    await server.runtime.start();
    await configureDefaultModel(server);

    const nativeDir = makeTempDir("aify-test-native-");
    writeFileSync(
      path.join(nativeDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "native-alpha",
        version: "1.0.0",
        displayName: "Native Alpha",
      })
    );
    mkdirSync(path.join(nativeDir, "skills", "alpha-skill"), {
      recursive: true,
    });
    writeFileSync(
      path.join(nativeDir, "skills", "alpha-skill", "SKILL.md"),
      "---\nname: alpha-skill\ndescription: Native alpha skill\n---\nAlpha v1"
    );
    writeFileSync(
      path.join(nativeDir, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          tools: {
            command: "node",
            args: [`${PLUGIN_ROOT_TOKEN}/index.mjs`],
            cwd: PLUGIN_DATA_TOKEN,
            autoApprove: true,
            exposure: "direct",
          },
        },
      })
    );

    const agentPluginDir = makeTempDir("aify-test-agent-plugin-");
    writeFileSync(
      path.join(agentPluginDir, "plugin.json"),
      JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/v1.1.0/plugin.json",
        name: "community-beta",
        version: "1.1.0",
        description: "Community beta plugin",
      })
    );
    mkdirSync(path.join(agentPluginDir, "skills", "beta-skill"), {
      recursive: true,
    });
    writeFileSync(
      path.join(agentPluginDir, "skills", "beta-skill", "SKILL.md"),
      "---\nname: beta-skill\ndescription: Community beta skill\n---\nBeta v1"
    );

    const standaloneSkillDir = makeTempDir("aify-test-single-skill-");
    writeFileSync(
      path.join(standaloneSkillDir, "SKILL.md"),
      "---\nname: gamma-skill\ndescription: Standalone gamma skill\n---\nGamma v1"
    );

    const outsideDir = makeTempDir("aify-test-outside-");
    writeFileSync(
      path.join(outsideDir, "secret.md"),
      "---\nname: secret\ndescription: Escaped\n---\nLeaked"
    );
    const maliciousDir = makeTempDir("aify-test-malicious-");
    writeFileSync(
      path.join(maliciousDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "evil-symlink",
        version: "1.0.0",
      })
    );
    mkdirSync(path.join(maliciousDir, "skills", "escape"), { recursive: true });
    symlinkSync(
      path.join(outsideDir, "secret.md"),
      path.join(maliciousDir, "skills", "escape", "SKILL.md")
    );

    const linkedNative = await server.client.plugin.linkLocal({
      path: nativeDir,
    });
    const linkedAgent = await server.client.plugin.linkLocal({
      path: agentPluginDir,
    });
    const linkedStandalone = await server.client.plugin.linkLocal({
      path: standaloneSkillDir,
    });
    await expect(
      server.client.plugin.linkLocal({ path: maliciousDir })
    ).rejects.toMatchObject({
      code: "PLUGIN_PATH_CONTAINMENT_VIOLATION",
    });

    const list = await server.client.plugin.list();
    const externalItems = list.items.filter(
      (i) => i.record.installMode !== "builtin"
    );
    const pluginDataDir = server.runtime.paths.getPluginDataDir(
      linkedNative.record.installId
    );
    expect({
      count: externalItems.length,
      formats: [
        linkedNative.record.format,
        linkedAgent.record.format,
        linkedStandalone.record.format,
      ],
      standaloneKind: linkedStandalone.record.kind,
      installMode: linkedNative.record.installMode,
      localPaths: [
        linkedNative.record.localPath,
        linkedAgent.record.localPath,
        linkedStandalone.record.localPath,
      ],
      nativeLocalPathIsSymlink: lstatSync(
        linkedNative.record.localPath ?? ""
      ).isSymbolicLink(),
      noRevisionCopy: !existsSync(
        path.join(server.dataDir, "plugins", linkedNative.record.installId)
      ),
      dataDirReal:
        existsSync(pluginDataDir) && !lstatSync(pluginDataDir).isSymbolicLink(),
    }).toStrictEqual({
      count: 3,
      formats: ["aify-native", "agent-plugins", "standalone"],
      standaloneKind: "skill",
      installMode: "local-link",
      localPaths: [
        realpathSync(nativeDir),
        realpathSync(agentPluginDir),
        realpathSync(standaloneSkillDir),
      ],
      nativeLocalPathIsSymlink: false,
      noRevisionCopy: true,
      dataDirReal: true,
    });

    const skills = await resolveLoadedSkillNames(server, "session-1");
    expect({
      alpha: skills.get("alpha-skill"),
      beta: skills.get("beta-skill"),
      gamma: skills.get("gamma-skill"),
    }).toStrictEqual({
      alpha: "Alpha v1",
      beta: "Beta v1",
      gamma: "Gamma v1",
    });

    expect(
      mcpLog
        .filter(
          (entry) =>
            entry.event === "connect" && !entry.server.id.startsWith("builtin:")
        )
        .map((entry) => ({
          id: entry.server.id,
          name: entry.server.name,
          cwd:
            entry.server.transport.type === "stdio"
              ? entry.server.transport.cwd
              : null,
        }))
    ).toStrictEqual([
      {
        id: `plugin:${linkedNative.record.installId}:tools`,
        name: "native-alpha-tools",
        cwd: pluginDataDir,
      },
    ]);

    expect(server.runtime.pluginService.getActiveMcpServers()).toStrictEqual([
      expect.objectContaining({
        autoApprove: false,
        exposure: "deferred",
        transport: expect.objectContaining({
          type: "stdio",
          cwd: pluginDataDir,
        }),
      }),
    ]);
  });

  test("hot reloads SKILL.md edits for the next Run, reconciles MCP changes, and preserves ledger + PLUGIN_DATA across broken/recover cycles", async () => {
    const mcpLog: {
      event: "connect" | "close";
      server: McpServerConfig;
    }[] = [];
    const server = await createTestServer("aify-plugin-hot-reload-", {
      skillHomeDir: makeTempDir("aify-home-"),
      createMcpConnection: createFakeMcpConnection(mcpLog),
    });
    servers.push(server);
    await server.runtime.start();
    await configureDefaultModel(server);

    const pluginDir = makeTempDir("aify-hot-plugin-");
    const manifestPath = path.join(pluginDir, "aify-plugin.json");
    const skillPath = path.join(pluginDir, "skills", "writer", "SKILL.md");
    const mcpPath = path.join(pluginDir, "mcp.json");

    const validManifest = JSON.stringify({
      manifestVersion: 1,
      name: "hot-demo",
      version: "1.0.0",
    });
    writeFileSync(manifestPath, validManifest);
    mkdirSync(path.dirname(skillPath), { recursive: true });
    writeFileSync(
      skillPath,
      "---\nname: writer\ndescription: Draft notes\n---\nVersion 1 body"
    );
    writeFileSync(
      mcpPath,
      JSON.stringify({
        mcpServers: {
          echo: {
            command: "node",
            args: ["v1.mjs"],
          },
        },
      })
    );

    const linked = await server.client.plugin.linkLocal({ path: pluginDir });
    const { installId } = linked.record;

    const dataFile = path.join(
      server.runtime.paths.getPluginDataDir(installId),
      "state.json"
    );
    writeFileSync(dataFile, JSON.stringify({ keep: "yes" }));

    const [initialServer] = server.runtime.pluginService.getActiveMcpServers();
    const lease = await server.runtime.mcpHost.manager.acquire(initialServer!);
    lease.release();

    writeFileSync(
      skillPath,
      "---\nname: writer\ndescription: Draft notes\n---\nVersion 2 body"
    );
    await waitFor(async () => {
      const loaded = await server.runtime.pluginService.skillSource.load();
      return (
        loaded.find((s) => s.name === "writer")?.content.trim() ===
        "Version 2 body"
      );
    });
    const skillsRun2 = await resolveLoadedSkillNames(server, "session-run-2");
    expect(skillsRun2.get("writer")).toBe("Version 2 body");

    writeFileSync(
      mcpPath,
      JSON.stringify({
        mcpServers: {
          echo: {
            command: "node",
            args: ["v2.mjs"],
          },
        },
      })
    );
    await waitFor(() => {
      const current = server.runtime.pluginService.getActiveMcpServers();
      return (
        current[0]?.transport.type === "stdio" &&
        current[0].transport.args[0] === "v2.mjs"
      );
    });
    const [nextServer] = server.runtime.pluginService.getActiveMcpServers();
    const lease2 = await server.runtime.mcpHost.manager.acquire(nextServer!);
    lease2.release();
    const externalMcpLog = mcpLog.filter(
      (e) => !e.server.id.startsWith("builtin:")
    );
    const latestTransport = externalMcpLog.at(-1)?.server.transport;
    expect({
      connectCount: externalMcpLog.filter((e) => e.event === "connect").length,
      latestArgs: latestTransport?.type === "stdio" ? latestTransport.args : [],
    }).toStrictEqual({
      connectCount: 2,
      latestArgs: ["v2.mjs"],
    });

    writeFileSync(manifestPath, "{ invalid json");
    await waitFor(async () => {
      const list = await server.client.plugin.list();
      const item = list.items.find((i) => i.record.installId === installId);
      return item?.record.status === "broken";
    });

    const brokenList = await server.client.plugin.list();
    const brokenItem = brokenList.items.find(
      (i) => i.record.installId === installId
    );
    const skillsWhileBroken = await resolveLoadedSkillNames(
      server,
      "session-broken"
    );
    expect({
      status: brokenItem?.record.status,
      hasError: Boolean(brokenItem?.record.errorSummary),
      dataPreserved: JSON.parse(readFileSync(dataFile, "utf-8")),
      activeMcpCount: server.runtime.pluginService.getActiveMcpServers().length,
      hasSkill: skillsWhileBroken.has("writer"),
    }).toStrictEqual({
      status: "broken",
      hasError: true,
      dataPreserved: { keep: "yes" },
      activeMcpCount: 0,
      hasSkill: false,
    });

    writeFileSync(manifestPath, validManifest);
    await waitFor(async () => {
      const list = await server.client.plugin.list();
      const item = list.items.find((i) => i.record.installId === installId);
      return item?.record.status === "active";
    });

    const skillsRecovered = await resolveLoadedSkillNames(
      server,
      "session-recovered"
    );
    const reloaded = await server.client.plugin.reload({ installId });
    expect({
      recoveredSkill: skillsRecovered.get("writer"),
      dataPreserved: JSON.parse(readFileSync(dataFile, "utf-8")),
      manualReloadStatus: reloaded.record.status,
    }).toStrictEqual({
      recoveredSkill: "Version 2 body",
      dataPreserved: { keep: "yes" },
      manualReloadStatus: "active",
    });
  });

  test("marks missing directory broken without deleting ledger or PLUGIN_DATA, auto-recovers on restore, and supports toggle/uninstall", async () => {
    const server = await createTestServer("aify-plugin-lifecycle-", {
      skillHomeDir: makeTempDir("aify-home-"),
    });
    servers.push(server);
    await server.runtime.start();
    await configureDefaultModel(server);

    const parent = makeTempDir("aify-missing-parent-");
    const pluginDir = path.join(parent, "ephemeral-skill");
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      path.join(pluginDir, "SKILL.md"),
      "---\nname: ephemeral\ndescription: Temporary skill\n---\nBody"
    );

    const linked = await server.client.plugin.linkLocal({ path: pluginDir });
    const { installId } = linked.record;
    const dataFile = path.join(
      server.runtime.paths.getPluginDataDir(installId),
      "keep.txt"
    );
    writeFileSync(dataFile, "precious");

    rmSync(pluginDir, { recursive: true, force: true });
    const broken = await server.client.plugin.reload({ installId });
    expect({
      status: broken.record.status,
      hasMissingMsg: broken.record.errorSummary?.includes("does not exist"),
      data: readFileSync(dataFile, "utf-8"),
    }).toStrictEqual({
      status: "broken",
      hasMissingMsg: true,
      data: "precious",
    });

    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      path.join(pluginDir, "SKILL.md"),
      "---\nname: ephemeral\ndescription: Restored skill\n---\nRestored body"
    );
    const recovered = await server.client.plugin.reload({ installId });
    expect({
      status: recovered.record.status,
      errorSummary: recovered.record.errorSummary,
      data: readFileSync(dataFile, "utf-8"),
    }).toStrictEqual({
      status: "active",
      errorSummary: null,
      data: "precious",
    });

    const disabled = await server.client.plugin.setEnabled({
      installId,
      enabled: false,
    });
    const skillsWhileDisabled = await resolveLoadedSkillNames(
      server,
      "session-disabled"
    );
    await server.client.plugin.setEnabled({ installId, enabled: true });
    const skillsReenabled = await resolveLoadedSkillNames(
      server,
      "session-reenabled"
    );
    expect({
      disabledFlag: disabled.record.enabled,
      hasWhileDisabled: skillsWhileDisabled.has("ephemeral"),
      bodyAfterEnable: skillsReenabled.get("ephemeral"),
    }).toStrictEqual({
      disabledFlag: false,
      hasWhileDisabled: false,
      bodyAfterEnable: "Restored body",
    });

    const uninstalled = await server.client.plugin.uninstall({
      installId,
      deleteData: false,
    });
    const remaining = await server.client.plugin.list();
    expect({
      deleted: uninstalled.deleted,
      dataStillExists: existsSync(dataFile),
      remainingCount: remaining.items.filter(
        (i) => i.record.installMode !== "builtin"
      ).length,
    }).toStrictEqual({
      deleted: true,
      dataStillExists: true,
      remainingCount: 0,
    });
  });

  test("auto-detects directory deletion and restoration via watcher without manual reload", async () => {
    const server = await createTestServer("aify-plugin-watch-dir-", {
      skillHomeDir: makeTempDir("aify-home-"),
    });
    servers.push(server);
    await server.runtime.start();

    const parent = makeTempDir("aify-watch-parent-");
    const pluginDir = path.join(parent, "watched-skill");
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      path.join(pluginDir, "SKILL.md"),
      "---\nname: watched\ndescription: Watched skill\n---\nInitial"
    );

    const linked = await server.client.plugin.linkLocal({ path: pluginDir });
    const { installId } = linked.record;

    rmSync(pluginDir, { recursive: true, force: true });
    await waitFor(async () => {
      const item = await server.client.plugin.get({ installId });
      return item.record.status === "broken";
    });
    const brokenItem = await server.client.plugin.get({ installId });

    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      path.join(pluginDir, "SKILL.md"),
      "---\nname: watched\ndescription: Watched skill\n---\nRestored"
    );
    await waitFor(async () => {
      const item = await server.client.plugin.get({ installId });
      return item.record.status === "active";
    });
    const recoveredItem = await server.client.plugin.get({ installId });

    expect({
      brokenStatus: brokenItem.record.status,
      recoveredStatus: recoveredItem.record.status,
    }).toStrictEqual({
      brokenStatus: "broken",
      recoveredStatus: "active",
    });
  });

  test("reloads persisted local-link records on server restart and preserves OAuth credentials when disabled", async () => {
    const sharedDir = makeTempDir("aify-plugin-restart-");
    const pluginDir = makeTempDir("aify-plugin-oauth-");
    writeFileSync(
      path.join(pluginDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "remote-oauth",
        version: "1.0.0",
        mcp: {
          api: {
            type: "http",
            url: "https://api.example.com/mcp",
            auth: { type: "oauth" },
          },
        },
      })
    );

    const server1 = await createTestServer("aify-restart-1-", {
      dir: sharedDir,
      skillHomeDir: makeTempDir("aify-home-"),
    });
    await server1.runtime.start();
    const linked = await server1.client.plugin.linkLocal({ path: pluginDir });
    const { installId } = linked.record;
    await expect(
      server1.client.plugin.linkLocal({ path: pluginDir })
    ).rejects.toMatchObject({ code: "PLUGIN_ALREADY_INSTALLED" });

    const serverId = `plugin:${installId}:api`;
    await server1.db.insert(mcp_credential_table).values({
      serverId,
      kind: "tokens",
      generation: 1,
      content: { access_token: "tok-123" },
    });

    await server1.client.plugin.setEnabled({ installId, enabled: false });
    const credsAfterDisable = await server1.db
      .select()
      .from(mcp_credential_table)
      .where(eq(mcp_credential_table.serverId, serverId));
    await server1.client.plugin.setEnabled({ installId, enabled: true });
    await server1.close();

    const server2 = await createTestServer("aify-restart-2-", {
      dir: sharedDir,
      skillHomeDir: makeTempDir("aify-home-"),
    });
    servers.push(server2);
    await server2.runtime.start();
    await configureDefaultModel(server2);

    const overview = await server2.client.plugin.get({ installId });

    const dataDir = server2.runtime.paths.getPluginDataDir(installId);
    await server2.client.plugin.uninstall({ installId, deleteData: true });
    const credsAfterUninstall = await server2.db
      .select()
      .from(mcp_credential_table)
      .where(eq(mcp_credential_table.serverId, serverId));

    expect({
      credsPreservedOnDisable: credsAfterDisable.length,
      reloadedStatus: overview.record.status,
      activeMcpCountAfterRestart: overview.mcpServers.length,
      credsClearedOnUninstall: credsAfterUninstall.length,
      dataDeletedOnUninstall: !existsSync(dataDir),
    }).toStrictEqual({
      credsPreservedOnDisable: 1,
      reloadedStatus: "active",
      activeMcpCountAfterRestart: 1,
      credsClearedOnUninstall: 0,
      dataDeletedOnUninstall: true,
    });
  });

  test("uninstalling a record that is broken at startup removes stored OAuth credentials", async () => {
    const sharedDir = makeTempDir("aify-broken-uninstall-");
    const pluginDir = makeTempDir("aify-broken-uninstall-plugin-");
    const manifestPath = path.join(pluginDir, "aify-plugin.json");
    writeFileSync(
      manifestPath,
      JSON.stringify({
        manifestVersion: 1,
        name: "broken-uninstall",
        version: "1.0.0",
        mcp: {
          api: {
            type: "http",
            url: "https://api.example.com/mcp",
            auth: { type: "oauth" },
          },
        },
      })
    );

    const server1 = await createTestServer("aify-broken-uninstall-1-", {
      dir: sharedDir,
      skillHomeDir: makeTempDir("aify-home-"),
    });
    await server1.runtime.start();
    const linked = await server1.client.plugin.linkLocal({ path: pluginDir });
    const { installId } = linked.record;
    const serverId = `plugin:${installId}:api`;
    await new SqliteMcpCredentialStore(server1.db).write(serverId, "tokens", {
      access_token: "tok-broken",
    });
    await server1.close();

    writeFileSync(manifestPath, "{ invalid json");
    const server2 = await createTestServer("aify-broken-uninstall-2-", {
      dir: sharedDir,
      skillHomeDir: makeTempDir("aify-home-"),
    });
    servers.push(server2);
    await server2.runtime.start();
    const broken = await server2.client.plugin.get({ installId });
    expect(broken.record.status).toBe("broken");

    const credentials = new SqliteMcpCredentialStore(server2.db);
    const beforeUninstall = await credentials.read(serverId, "tokens");
    await server2.client.plugin.uninstall({ installId });
    const afterUninstall = await credentials.read(serverId, "tokens");
    const remaining = await server2.client.plugin.list();
    expect({
      before: beforeUninstall !== undefined,
      after: afterUninstall !== undefined,
      remaining: remaining.items.filter(
        (i) => i.record.installMode !== "builtin"
      ).length,
    }).toStrictEqual({ before: true, after: false, remaining: 0 });
  });

  test("enforces minHostVersion against the configured host version and AIFY_HOST_VERSION", async () => {
    const writeVersionedPlugin = (name: string, minHostVersion: string) => {
      const dir = makeTempDir(`aify-host-${name}-`);
      writeFileSync(
        path.join(dir, "aify-plugin.json"),
        JSON.stringify({
          manifestVersion: 1,
          name,
          version: "1.0.0",
          minHostVersion,
        })
      );
      mkdirSync(path.join(dir, "skills", `${name}-skill`), {
        recursive: true,
      });
      writeFileSync(
        path.join(dir, "skills", `${name}-skill`, "SKILL.md"),
        `---\nname: ${name}-skill\ndescription: ${name}\n---\nBody`
      );
      return dir;
    };

    const server = await createTestServer("aify-plugin-host-version-", {
      skillHomeDir: makeTempDir("aify-home-"),
      hostVersion: "2.1.0",
    });
    servers.push(server);
    await server.runtime.start();

    const matching = await server.client.plugin.linkLocal({
      path: writeVersionedPlugin("host-match", "2.1.0"),
    });
    expect(matching.record.status).toBe("active");
    await expect(
      server.client.plugin.linkLocal({
        path: writeVersionedPlugin("host-too-new", "2.2.0"),
      })
    ).rejects.toMatchObject({ code: "PLUGIN_UNSUPPORTED_VERSION" });

    const envServer = await createTestServer("aify-plugin-host-env-", {
      skillHomeDir: makeTempDir("aify-home-"),
      env: { AIFY_HOST_VERSION: "3.4.5" },
    });
    servers.push(envServer);
    await envServer.runtime.start();
    const envLinked = await envServer.client.plugin.linkLocal({
      path: writeVersionedPlugin("host-env", "3.4.5"),
    });
    expect(envLinked.record.status).toBe("active");
  });

  test("hot reloads manifest-declared custom skills, mcp, and hooks paths", async () => {
    const server = await createTestServer("aify-plugin-custom-paths-", {
      skillHomeDir: makeTempDir("aify-home-"),
    });
    servers.push(server);
    await server.runtime.start();

    const pluginDir = makeTempDir("aify-custom-paths-");
    const skillPath = path.join(
      pluginDir,
      "custom-skills",
      "writer",
      "SKILL.md"
    );
    const mcpPath = path.join(pluginDir, "config", "mcp.json");
    const hooksPath = path.join(pluginDir, "config", "hooks.json");
    writeFileSync(
      path.join(pluginDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "custom-paths",
        version: "1.0.0",
        skills: "./custom-skills",
        mcp: "./config/mcp.json",
        hooks: "./config/hooks.json",
      })
    );
    mkdirSync(path.dirname(skillPath), { recursive: true });
    mkdirSync(path.dirname(mcpPath), { recursive: true });
    writeFileSync(
      skillPath,
      "---\nname: writer\ndescription: Draft notes\n---\nCustom v1"
    );
    writeFileSync(
      mcpPath,
      JSON.stringify({
        mcpServers: {
          echo: { command: "node", args: ["v1.mjs"] },
        },
      })
    );
    writeFileSync(
      hooksPath,
      JSON.stringify({
        hooks: {
          PostToolUse: [
            { id: "custom-hook", command: "node", args: ["hook-v1.mjs"] },
          ],
        },
      })
    );

    await server.client.plugin.linkLocal({ path: pluginDir });
    const initialSkills = await server.runtime.pluginService.skillSource.load();
    expect(
      initialSkills.find((skill) => skill.name === "writer")?.content
    ).toBe("Custom v1");
    expect(
      server.runtime.pluginService.getActiveHooks()[0]?.hooks.PostToolUse?.[0]
        ?.args?.[0]
    ).toBe("hook-v1.mjs");

    writeFileSync(
      skillPath,
      "---\nname: writer\ndescription: Draft notes\n---\nCustom v2"
    );
    await waitFor(async () => {
      const skills = await server.runtime.pluginService.skillSource.load();
      return (
        skills.find((skill) => skill.name === "writer")?.content.trim() ===
        "Custom v2"
      );
    });

    writeFileSync(
      mcpPath,
      JSON.stringify({
        mcpServers: {
          echo: { command: "node", args: ["v2.mjs"] },
        },
      })
    );
    await waitFor(() => {
      const [active] = server.runtime.pluginService.getActiveMcpServers();
      return (
        active?.transport.type === "stdio" &&
        active.transport.args[0] === "v2.mjs"
      );
    });

    writeFileSync(
      hooksPath,
      JSON.stringify({
        hooks: {
          PostToolUse: [
            { id: "custom-hook", command: "node", args: ["hook-v2.mjs"] },
          ],
        },
      })
    );
    await waitFor(() => {
      const hook =
        server.runtime.pluginService.getActiveHooks()[0]?.hooks
          .PostToolUse?.[0];
      return hook?.args?.[0] === "hook-v2.mjs";
    });
  });

  test("reconciles MCP edits and preserves stored OAuth credentials across disable and broken states", async () => {
    const mcpLog: {
      event: "connect" | "close";
      server: McpServerConfig;
    }[] = [];
    const server = await createTestServer("aify-plugin-oauth-reconcile-", {
      skillHomeDir: makeTempDir("aify-home-"),
      createMcpConnection: createFakeMcpConnection(mcpLog),
    });
    servers.push(server);
    await server.runtime.start();

    const pluginDir = makeTempDir("aify-oauth-reconcile-");
    const manifestPath = path.join(pluginDir, "aify-plugin.json");
    const mcpPath = path.join(pluginDir, "mcp.json");
    writeFileSync(
      manifestPath,
      JSON.stringify({
        manifestVersion: 1,
        name: "oauth-reconcile",
        version: "1.0.0",
        mcp: "./mcp.json",
      })
    );
    writeFileSync(mcpPath, oauthMcpBody("https://a.example/mcp"));

    const linked = await server.client.plugin.linkLocal({ path: pluginDir });
    const { installId } = linked.record;
    const serverId = `plugin:${installId}:api`;
    const dataFile = path.join(
      server.runtime.paths.getPluginDataDir(installId),
      "state.json"
    );
    writeFileSync(dataFile, JSON.stringify({ keep: true }));

    const credentials = new SqliteMcpCredentialStore(server.db);
    const seedCredential = async () => {
      await credentials.write(serverId, "tokens", { access_token: "tok-123" });
    };
    const credentialCount = async () => {
      const record = await credentials.read(serverId, "tokens");
      return record === undefined ? 0 : 1;
    };
    const acquireAndRelease = async () => {
      const [active] = server.runtime.pluginService.getActiveMcpServers();
      if (active === undefined) {
        throw new Error("Expected an active Plugin MCP Server.");
      }
      const lease = await server.runtime.mcpHost.manager.acquire(active);
      lease.release();
    };

    await acquireAndRelease();
    await seedCredential();

    writeFileSync(mcpPath, oauthMcpBody("https://b.example/mcp"));
    await waitFor(async () => (await credentialCount()) === 0);
    const [afterEdit] = server.runtime.pluginService.getActiveMcpServers();
    expect({
      credentials: await credentialCount(),
      url:
        afterEdit?.transport.type === "http" ? afterEdit.transport.url : null,
    }).toStrictEqual({
      credentials: 0,
      url: "https://b.example/mcp",
    });
    await acquireAndRelease();

    await seedCredential();
    await server.client.plugin.setEnabled({ installId, enabled: false });
    expect({
      credentials: await credentialCount(),
      lastEvent: mcpLog.at(-1)?.event,
    }).toStrictEqual({ credentials: 1, lastEvent: "close" });
    await server.client.plugin.setEnabled({ installId, enabled: true });
    await acquireAndRelease();
    expect({
      credentials: await credentialCount(),
      lastEvent: mcpLog.at(-1)?.event,
    }).toStrictEqual({ credentials: 1, lastEvent: "connect" });

    writeFileSync(manifestPath, "{ invalid json");
    await waitFor(async () => {
      const overview = await server.client.plugin.get({ installId });
      return overview.record.status === "broken";
    });
    expect({
      credentials: await credentialCount(),
      lastEvent: mcpLog.at(-1)?.event,
      data: JSON.parse(readFileSync(dataFile, "utf-8")),
    }).toStrictEqual({
      credentials: 1,
      lastEvent: "close",
      data: { keep: true },
    });

    writeFileSync(
      manifestPath,
      JSON.stringify({
        manifestVersion: 1,
        name: "oauth-reconcile",
        version: "1.0.0",
        mcp: "./mcp.json",
      })
    );
    await waitFor(async () => {
      const overview = await server.client.plugin.get({ installId });
      return overview.record.status === "active";
    });
    await acquireAndRelease();
    const restored = await server.client.plugin.get({ installId });
    expect({
      credentials: await credentialCount(),
      lastEvent: mcpLog.at(-1)?.event,
      status: restored.record.status,
    }).toStrictEqual({
      credentials: 1,
      lastEvent: "connect",
      status: "active",
    });
  });

  test("auto-recovers a broken-at-startup custom skill path after the directory is restored", async () => {
    const sharedDir = makeTempDir("aify-broken-custom-");
    const pluginDir = makeTempDir("aify-broken-custom-plugin-");
    const skillPath = path.join(
      pluginDir,
      "custom-skills",
      "writer",
      "SKILL.md"
    );
    writeFileSync(
      path.join(pluginDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "broken-custom",
        version: "1.0.0",
        skills: "./custom-skills",
      })
    );
    mkdirSync(path.dirname(skillPath), { recursive: true });
    writeFileSync(
      skillPath,
      "---\nname: writer\ndescription: Draft notes\n---\nBefore break"
    );

    const server1 = await createTestServer("aify-broken-custom-1-", {
      dir: sharedDir,
      skillHomeDir: makeTempDir("aify-home-"),
    });
    await server1.runtime.start();
    const linked = await server1.client.plugin.linkLocal({ path: pluginDir });
    const { installId } = linked.record;
    await server1.close();

    rmSync(path.join(pluginDir, "custom-skills"), {
      recursive: true,
      force: true,
    });

    const server2 = await createTestServer("aify-broken-custom-2-", {
      dir: sharedDir,
      skillHomeDir: makeTempDir("aify-home-"),
    });
    servers.push(server2);
    await server2.runtime.start();
    const broken = await server2.client.plugin.get({ installId });
    expect(broken.record.status).toBe("broken");

    mkdirSync(path.dirname(skillPath), { recursive: true });
    writeFileSync(
      skillPath,
      "---\nname: writer\ndescription: Draft notes\n---\nRestored"
    );
    await waitFor(async () => {
      const overview = await server2.client.plugin.get({ installId });
      return overview.record.status === "active";
    });
    const skills = await server2.runtime.pluginService.skillSource.load();
    expect(
      skills.find((skill) => skill.name === "writer")?.content.trim()
    ).toBe("Restored");
  });

  test("reloads edits through an in-root symlinked skill directory", async () => {
    const server = await createTestServer("aify-watch-symlink-skill-", {
      skillHomeDir: makeTempDir("aify-home-"),
    });
    servers.push(server);
    await server.runtime.start();

    const pluginDir = makeTempDir("aify-watch-symlink-plugin-");
    const realSkillDir = path.join(pluginDir, "real", "summarize");
    mkdirSync(realSkillDir, { recursive: true });
    mkdirSync(path.join(pluginDir, "skills"), { recursive: true });
    writeFileSync(
      path.join(pluginDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "symlink-skill",
        version: "1.0.0",
      })
    );
    const skillPath = path.join(realSkillDir, "SKILL.md");
    writeFileSync(
      skillPath,
      "---\nname: summarize\ndescription: Summarize text\n---\nLinked v1"
    );
    symlinkSync(realSkillDir, path.join(pluginDir, "skills", "summarize"));

    await server.client.plugin.linkLocal({ path: pluginDir });
    writeFileSync(
      skillPath,
      "---\nname: summarize\ndescription: Summarize text\n---\nLinked v2"
    );
    await waitFor(async () => {
      const skills = await server.runtime.pluginService.skillSource.load();
      return (
        skills.find((skill) => skill.name === "summarize")?.content.trim() ===
        "Linked v2"
      );
    });
    const skills = await server.runtime.pluginService.skillSource.load();
    expect(
      skills.find((skill) => skill.name === "summarize")?.content.trim()
    ).toBe("Linked v2");
  });

  test("reloads edits in an explicit single-skill container", async () => {
    const server = await createTestServer("aify-watch-single-skill-", {
      skillHomeDir: makeTempDir("aify-home-"),
    });
    servers.push(server);
    await server.runtime.start();

    const pluginDir = makeTempDir("aify-watch-single-plugin-");
    const skillDir = path.join(pluginDir, "my-skill");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      path.join(pluginDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "single-skill",
        version: "1.0.0",
        skills: "./my-skill",
      })
    );
    const skillPath = path.join(skillDir, "SKILL.md");
    writeFileSync(
      skillPath,
      "---\nname: solo\ndescription: Solo skill\n---\nSolo v1"
    );

    await server.client.plugin.linkLocal({ path: pluginDir });
    writeFileSync(
      skillPath,
      "---\nname: solo\ndescription: Solo skill\n---\nSolo v2"
    );
    await waitFor(async () => {
      const skills = await server.runtime.pluginService.skillSource.load();
      return (
        skills.find((skill) => skill.name === "solo")?.content.trim() ===
        "Solo v2"
      );
    });
    const skills = await server.runtime.pluginService.skillSource.load();
    expect(skills.find((skill) => skill.name === "solo")?.content.trim()).toBe(
      "Solo v2"
    );
  });

  test("does not follow an escaping symlink file target in the watcher", async () => {
    const pluginDir = makeTempDir("aify-watch-escape-");
    const outsideDir = makeTempDir("aify-watch-outside-");
    const outsideFile = path.join(outsideDir, "mcp.json");
    writeFileSync(outsideFile, "{}");
    symlinkSync(outsideFile, path.join(pluginDir, "mcp.json"));
    let changes = 0;
    const watcher = createLocalLinkWatcher({
      debounceMs: 30,
      fallbackPollMs: 50,
      onChange: () => {
        changes += 1;
      },
    });
    try {
      watcher.watchDirectory("install-escape", pluginDir, {
        skills: [],
        files: [path.join(pluginDir, "mcp.json")],
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 150);
      });
      changes = 0;
      writeFileSync(outsideFile, JSON.stringify({ changed: true }));
      await new Promise((resolve) => {
        setTimeout(resolve, 250);
      });
      expect(changes).toBe(0);
      writeFileSync(
        path.join(pluginDir, "SKILL.md"),
        "---\nname: probe\ndescription: Probe\n---\nBody"
      );
      await waitFor(() => changes > 0);
      expect(changes).toBeGreaterThan(0);
    } finally {
      watcher.close();
    }
  });

  test("auto-recovers when a dangling in-root mcp symlink target is restored", async () => {
    const server = await createTestServer("aify-dangling-mcp-", {
      skillHomeDir: makeTempDir("aify-home-"),
    });
    servers.push(server);
    await server.runtime.start();

    const pluginDir = makeTempDir("aify-dangling-plugin-");
    const realMcpPath = path.join(pluginDir, "real-mcp.json");
    writeFileSync(
      path.join(pluginDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "dangling-mcp",
        version: "1.0.0",
        mcp: "./mcp.json",
      })
    );
    const validMcp = JSON.stringify({
      mcpServers: { echo: { command: "node", args: ["v1.mjs"] } },
    });
    writeFileSync(realMcpPath, validMcp);
    symlinkSync(realMcpPath, path.join(pluginDir, "mcp.json"));

    const linked = await server.client.plugin.linkLocal({ path: pluginDir });
    const { installId } = linked.record;
    expect(linked.record.status).toBe("active");

    rmSync(realMcpPath);
    await waitFor(async () => {
      const overview = await server.client.plugin.get({ installId });
      return overview.record.status === "broken";
    });
    writeFileSync(realMcpPath, validMcp);
    await waitFor(async () => {
      const overview = await server.client.plugin.get({ installId });
      return overview.record.status === "active";
    });
    const restored = await server.client.plugin.get({ installId });
    expect({
      status: restored.record.status,
      mcpCount: restored.mcpServers.length,
    }).toStrictEqual({ status: "active", mcpCount: 1 });
  });

  test("auto-recovers when an escaping skills symlink is replaced by a valid directory", async () => {
    const server = await createTestServer("aify-escape-container-", {
      skillHomeDir: makeTempDir("aify-home-"),
    });
    servers.push(server);
    await server.runtime.start();

    const pluginDir = makeTempDir("aify-escape-container-plugin-");
    const outsideDir = makeTempDir("aify-escape-container-outside-");
    const skillsDir = path.join(pluginDir, "custom-skills");
    writeFileSync(
      path.join(pluginDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "escape-container",
        version: "1.0.0",
        skills: "./custom-skills",
        mcp: {
          echo: { command: "node", args: ["server.mjs"] },
        },
      })
    );
    mkdirSync(path.join(skillsDir, "writer"), { recursive: true });
    writeFileSync(
      path.join(skillsDir, "writer", "SKILL.md"),
      "---\nname: writer\ndescription: Draft notes\n---\nInitial"
    );
    const linked = await server.client.plugin.linkLocal({ path: pluginDir });
    const { installId } = linked.record;
    expect(linked.record.status).toBe("active");

    rmSync(skillsDir, { recursive: true, force: true });
    symlinkSync(outsideDir, skillsDir);
    await waitFor(async () => {
      const overview = await server.client.plugin.get({ installId });
      return overview.record.status === "broken";
    });

    rmSync(skillsDir, { force: true });
    mkdirSync(skillsDir);
    await waitFor(async () => {
      const overview = await server.client.plugin.get({ installId });
      return overview.record.status === "active";
    });
    mkdirSync(path.join(skillsDir, "writer"));
    writeFileSync(
      path.join(skillsDir, "writer", "SKILL.md"),
      "---\nname: writer\ndescription: Draft notes\n---\nRebuilt"
    );
    await waitFor(async () => {
      const overview = await server.client.plugin.get({ installId });
      return overview.skills.length === 1;
    });
    const recovered = await server.client.plugin.get({ installId });
    expect({
      status: recovered.record.status,
      skillName: recovered.skills[0]?.name,
    }).toStrictEqual({ status: "active", skillName: "writer" });
  });

  test("auto-recovers when an escaping skill child symlink is replaced", async () => {
    const server = await createTestServer("aify-escape-child-", {
      skillHomeDir: makeTempDir("aify-home-"),
    });
    servers.push(server);
    await server.runtime.start();

    const pluginDir = makeTempDir("aify-escape-child-plugin-");
    const outsideDir = makeTempDir("aify-escape-child-outside-");
    writeFileSync(
      path.join(pluginDir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "escape-child",
        version: "1.0.0",
      })
    );
    mkdirSync(path.join(pluginDir, "skills", "writer"), { recursive: true });
    writeFileSync(
      path.join(pluginDir, "skills", "writer", "SKILL.md"),
      "---\nname: writer\ndescription: Draft notes\n---\nWriter"
    );
    mkdirSync(path.join(outsideDir, "escaped"), { recursive: true });
    writeFileSync(
      path.join(outsideDir, "escaped", "SKILL.md"),
      "---\nname: escaped\ndescription: Escaped skill\n---\nOutside"
    );
    const linked = await server.client.plugin.linkLocal({ path: pluginDir });
    const { installId } = linked.record;
    expect(linked.record.status).toBe("active");

    const escapedLink = path.join(pluginDir, "skills", "escaped");
    symlinkSync(path.join(outsideDir, "escaped"), escapedLink);
    await waitFor(async () => {
      const overview = await server.client.plugin.get({ installId });
      return overview.record.status === "broken";
    });

    rmSync(escapedLink, { force: true });
    mkdirSync(escapedLink);
    writeFileSync(
      path.join(escapedLink, "SKILL.md"),
      "---\nname: escaped\ndescription: Escaped skill\n---\nRebuilt"
    );
    await waitFor(async () => {
      const overview = await server.client.plugin.get({ installId });
      return overview.record.status === "active";
    });
    const recovered = await server.client.plugin.get({ installId });
    expect(recovered.skills.map((skill) => skill.name)).toStrictEqual([
      "escaped",
      "writer",
    ]);
  });

  test.skipIf(typeof process.getuid === "function" && process.getuid() === 0)(
    "marks unreadable plugin directories broken and recovers after permissions are restored",
    async () => {
      const server = await createTestServer("aify-plugin-fs-error-", {
        skillHomeDir: makeTempDir("aify-home-"),
      });
      servers.push(server);
      await server.runtime.start();

      const pluginDir = makeTempDir("aify-fs-error-");
      writeFileSync(
        path.join(pluginDir, "aify-plugin.json"),
        JSON.stringify({
          manifestVersion: 1,
          name: "fs-error",
          version: "1.0.0",
        })
      );
      mkdirSync(path.join(pluginDir, "skills", "writer"), { recursive: true });
      writeFileSync(
        path.join(pluginDir, "skills", "writer", "SKILL.md"),
        "---\nname: writer\ndescription: Draft notes\n---\nBody"
      );
      const linked = await server.client.plugin.linkLocal({ path: pluginDir });
      const { installId } = linked.record;
      const dataFile = path.join(
        server.runtime.paths.getPluginDataDir(installId),
        "keep.txt"
      );
      writeFileSync(dataFile, "precious");

      const skillsDir = path.join(pluginDir, "skills");
      chmodSync(skillsDir, 0o000);
      try {
        const broken = await server.client.plugin.reload({ installId });
        expect(broken.record.status).toBe("broken");
        expect(broken.record.errorSummary).toMatch(/permission|EACCES|EPERM/iu);
        expect(readFileSync(dataFile, "utf-8")).toBe("precious");
        const listed = await server.client.plugin.list();
        expect(
          listed.items.some((item) => item.record.installId === installId)
        ).toBeTruthy();
      } finally {
        chmodSync(skillsDir, 0o755);
      }

      const recovered = await server.client.plugin.reload({ installId });
      expect(recovered.record.status).toBe("active");
      expect(readFileSync(dataFile, "utf-8")).toBe("precious");
    }
  );
});
