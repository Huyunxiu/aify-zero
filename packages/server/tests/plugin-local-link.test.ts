import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  AgentSession,
  createSessionAgent,
  McpExtension,
  SkillExtension,
} from "@workspace/agent";
import type { McpConnectionHandle, McpServerConfig } from "@workspace/agent";
import { mcp_credential_table } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test } from "vitest";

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
        protocol: "openai-chat",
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
    const pluginDataDir = server.runtime.paths.getPluginDataDir(
      linkedNative.record.installId
    );
    expect({
      count: list.items.length,
      formats: [
        linkedNative.record.format,
        linkedAgent.record.format,
        linkedStandalone.record.format,
      ],
      standaloneKind: linkedStandalone.record.kind,
      installMode: linkedNative.record.installMode,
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

    // 1. Edit SKILL.md -> debounced watcher reloads -> next Run sees Version 2 body.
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

    // 2. Edit mcp.json -> triggers McpHost.reconcile -> next acquire opens updated connection.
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
    const latestTransport = mcpLog.at(-1)?.server.transport;
    expect({
      connectCount: mcpLog.filter((e) => e.event === "connect").length,
      latestArgs: latestTransport?.type === "stdio" ? latestTransport.args : [],
    }).toStrictEqual({
      connectCount: 2,
      latestArgs: ["v2.mjs"],
    });

    // 3. Corrupt aify-plugin.json -> status becomes "broken", ledger & ${PLUGIN_DATA} preserved, MCP removed.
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

    // 4. Fix aify-plugin.json -> auto-recovers back to "active", ${PLUGIN_DATA} still intact.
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
      remainingCount: remaining.items.length,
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

  test("reloads persisted local-link records on server restart, wires HostAssembly MCP, and preserves OAuth credentials when disabled", async () => {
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

    // Seed an OAuth credential row for this plugin's MCP server.
    const serverId = `plugin:${installId}:api`;
    await server1.db.insert(mcp_credential_table).values({
      serverId,
      kind: "tokens",
      generation: 1,
      content: { access_token: "tok-123" },
    });

    // Disabling must preserve stored OAuth credentials while closing connections.
    await server1.client.plugin.setEnabled({ installId, enabled: false });
    const credsAfterDisable = await server1.db
      .select()
      .from(mcp_credential_table)
      .where(eq(mcp_credential_table.serverId, serverId));
    await server1.client.plugin.setEnabled({ installId, enabled: true });
    await server1.close();

    // Restart second server against the same DB: pluginService.start() reloads the record.
    const server2 = await createTestServer("aify-restart-2-", {
      dir: sharedDir,
      skillHomeDir: makeTempDir("aify-home-"),
    });
    servers.push(server2);
    await server2.runtime.start();
    await configureDefaultModel(server2);

    const host = await server2.runtime.resolveSessionHost({
      sessionId: "restart-session",
      botId: "default",
      model: { providerId: "test-provider", modelId: "test-model" },
    });
    const mcpExt = host.extensions?.find(
      (ext): ext is McpExtension => ext instanceof McpExtension
    );
    const overview = await server2.client.plugin.get({ installId });

    // Uninstalling with deleteData: true deletes both OAuth credentials and PLUGIN_DATA.
    const dataDir = server2.runtime.paths.getPluginDataDir(installId);
    await server2.client.plugin.uninstall({ installId, deleteData: true });
    const credsAfterUninstall = await server2.db
      .select()
      .from(mcp_credential_table)
      .where(eq(mcp_credential_table.serverId, serverId));

    expect({
      credsPreservedOnDisable: credsAfterDisable.length,
      reloadedStatus: overview.record.status,
      hasMcpExtension: mcpExt !== undefined,
      activeMcpCountAfterRestart: overview.mcpServers.length,
      credsClearedOnUninstall: credsAfterUninstall.length,
      dataDeletedOnUninstall: !existsSync(dataDir),
    }).toStrictEqual({
      credsPreservedOnDisable: 1,
      reloadedStatus: "active",
      hasMcpExtension: true,
      activeMcpCountAfterRestart: 1,
      credsClearedOnUninstall: 0,
      dataDeletedOnUninstall: true,
    });
  });
});
