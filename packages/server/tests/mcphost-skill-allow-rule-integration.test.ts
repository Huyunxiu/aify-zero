import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  createApprovalPattern,
  installMcpServerIdentity,
  McpExtension,
  SkillExtension,
} from "@workspace/agent";
import type {
  ExtensionAPI,
  McpConnectionHandle,
  McpToolDefinition,
  ModelGateway,
  RuntimeMcpServer,
  SessionHostConfig,
} from "@workspace/agent";
import {
  DEFAULT_BOT_ID,
  readApprovalRequestDescriptor,
} from "@workspace/agent-client";
import { allow_rule_table } from "@workspace/db";
import { afterEach, describe, expect, it } from "vitest";

import { SqliteMcpCredentialStore } from "../src/mcp/credentials";
import { mergeHostAndManagedMcpServers } from "../src/plugin/session-plugins";
import { createTestServer } from "./helpers";
import type { CreateTestServerOptions, TestServer } from "./helpers";

const placeholder = (ref: string): string => `\${${ref}}`;

const MODEL_REF = { providerId: "test-provider", modelId: "test-model" };

const SAMPLE_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "create_issue",
    description: "Create an issue.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: false },
  },
];

function writePluginFixture(
  dir: string,
  options: {
    readonly name: string;
    readonly skills?: readonly {
      readonly name: string;
      readonly body: string;
    }[];
    readonly config?: Record<string, unknown>;
    readonly mcp?: Record<string, unknown>;
  }
): void {
  mkdirSync(dir, { recursive: true });
  const manifest: Record<string, unknown> = {
    manifestVersion: 1,
    name: options.name,
    version: "1.0.0",
    ...(options.config === undefined ? {} : { config: options.config }),
    ...(options.mcp === undefined ? {} : { mcp: options.mcp }),
  };
  writeFileSync(
    path.join(dir, "aify-plugin.json"),
    JSON.stringify(manifest, null, 2),
    "utf-8"
  );
  for (const skill of options.skills ?? []) {
    const skillDir = path.join(dir, "skills", skill.name);
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      path.join(skillDir, "SKILL.md"),
      `---\nname: ${skill.name}\ndescription: Description for ${options.name}:${skill.name}\n---\n${skill.body}\n`,
      "utf-8"
    );
  }
}

async function seedDefaultProvider(server: TestServer): Promise<void> {
  await server.client.setting.update({
    providers: [
      {
        id: MODEL_REF.providerId,
        name: "Test Provider",
        protocol: "chat-completions",
        baseURL: "https://provider.example/v1",
        apiKey: "test-key",
        active: true,
        models: [{ id: MODEL_REF.modelId, name: "Test Model", active: true }],
      },
    ],
  });
}

async function mountMcpAndSkillExtensions(host: SessionHostConfig): Promise<{
  readonly registeredTools: Map<
    string,
    { readonly exposure?: string; readonly tool: unknown }
  >;
  readonly instructionsSections: Map<string, string>;
  readonly skillExtension?: SkillExtension;
  readonly mcpExtension?: McpExtension;
}> {
  const registeredTools = new Map<
    string,
    { readonly exposure?: string; readonly tool: unknown }
  >();
  const instructionsSections = new Map<string, string>();
  let skillExtension: SkillExtension | undefined;
  let mcpExtension: McpExtension | undefined;

  const api: ExtensionAPI = {
    agent: {
      name: "test-agent",
      sessionId: "test-session",
      projectDirs: host.projectDirs,
      sessionDir: host.sessionDir,
    },
    environment: {
      sessionId: "test-session",
      projectDirs: host.projectDirs,
      primaryProjectDir: host.projectDirs[0] ?? host.sessionDir,
      sessionDir: host.sessionDir,
      sandbox: host.sandbox,
    },
    tool: (name, tool, options) => {
      registeredTools.set(name, {
        ...(options?.exposure === undefined
          ? {}
          : { exposure: options.exposure }),
        tool,
      });
    },
    stream: {
      signal: () => undefined,
      openPart: () => Promise.reject(new Error("stream.openPart not used")),
      beginStep: () => Promise.reject(new Error("stream.beginStep not used")),
    },
    use: () => {
      throw new Error("capability not provided in test");
    },
    optional: () => undefined,
    on: () => undefined,
    instructionsSection: (section) => {
      instructionsSections.set(section.id, section.render());
    },
    instructionsDigest: () => "",
    provide: () => undefined,
  };

  for (const ext of host.extensions ?? []) {
    if (ext instanceof McpExtension) {
      mcpExtension = ext;
      await ext.init(api);
    } else if (ext instanceof SkillExtension) {
      skillExtension = ext;
      await ext.init(api);
    }
  }

  return {
    registeredTools,
    instructionsSections,
    skillExtension,
    mcpExtension,
  };
}

const unusedGateway = {} as ModelGateway;

describe("AIFY0-310 McpHost fingerprint isolation, Skill disambiguation, and Allow Rule hardening", () => {
  const servers: TestServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const server = servers.pop();
      if (server) {
        await server.close();
      }
    }
  });

  async function openServer(
    optionsOrFactory?:
      | CreateTestServerOptions
      | ((server: RuntimeMcpServer) => McpConnectionHandle)
  ): Promise<TestServer> {
    const options: CreateTestServerOptions =
      typeof optionsOrFactory === "function"
        ? { createMcpConnection: optionsOrFactory }
        : (optionsOrFactory ?? {});
    const server = await createTestServer("aify-310-", options);
    servers.push(server);
    await seedDefaultProvider(server);
    return server;
  }

  it("isolates McpHost connections across projects by Managed Secret fingerprint while sharing identical configs", async () => {
    const opened: RuntimeMcpServer[] = [];
    const server = await openServer((srv) => {
      opened.push(srv);
      return {
        listTools: () => Promise.resolve(SAMPLE_MCP_TOOLS),
        callTool: () =>
          Promise.resolve({
            content: [
              {
                type: "text",
                text:
                  srv.transport.type === "http"
                    ? (srv.transport.headers.Authorization ?? "")
                    : "",
              },
            ],
          }),
        close: () => Promise.resolve(),
      };
    });

    const pluginDir = path.join(server.dir, "linear-plugin");
    writePluginFixture(pluginDir, {
      name: "linear-suite",
      config: {
        apiToken: { type: "string", secret: true, required: true },
      },
      mcp: {
        linear: {
          type: "http",
          url: "https://mcp.linear.app/mcp",
          headers: {
            Authorization: `Bearer ${placeholder("secret.apiToken")}`,
          },
          autoApprove: true,
          exposure: "direct",
        },
      },
    });

    const linked = await server.client.plugin.linkLocal({ path: pluginDir });

    const dirA = path.join(server.dir, "proj-a");
    const dirB = path.join(server.dir, "proj-b");
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    const projA = await server.client.project.create({
      name: "Project A",
      primaryDir: dirA,
    });
    const projB = await server.client.project.create({
      name: "Project B",
      primaryDir: dirB,
    });

    await server.client.plugin.setSecret({
      installId: linked.record.installId,
      scope: "project",
      scopeId: projA!.id,
      key: "apiToken",
      mode: "encrypted",
      value: "secret-token-project-A",
    });
    await server.client.plugin.setSecret({
      installId: linked.record.installId,
      scope: "project",
      scopeId: projB!.id,
      key: "apiToken",
      mode: "encrypted",
      value: "secret-token-project-B",
    });

    const hostA1 = await server.runtime.resolveSessionHost({
      sessionId: "sess-a1",
      botId: DEFAULT_BOT_ID,
      projectId: projA!.id,
      model: MODEL_REF,
    });
    const hostA2 = await server.runtime.resolveSessionHost({
      sessionId: "sess-a2",
      botId: DEFAULT_BOT_ID,
      projectId: projA!.id,
      model: MODEL_REF,
    });
    const hostB = await server.runtime.resolveSessionHost({
      sessionId: "sess-b",
      botId: DEFAULT_BOT_ID,
      projectId: projB!.id,
      model: MODEL_REF,
    });

    const mountedA1 = await mountMcpAndSkillExtensions(hostA1);
    const mountedA2 = await mountMcpAndSkillExtensions(hostA2);
    const mountedB = await mountMcpAndSkillExtensions(hostB);

    // Project A sessions share 1 connection; Project B gets its own isolated connection.
    const externalOpened = opened.filter(
      (s) => s.runtime?.origin !== "builtin"
    );
    expect(externalOpened).toHaveLength(2);
    expect(
      externalOpened.map((s) =>
        s.transport.type === "http" ? s.transport.headers.Authorization : ""
      )
    ).toStrictEqual([
      "Bearer secret-token-project-A",
      "Bearer secret-token-project-B",
    ]);

    // Plugin manifest `exposure: "direct"` and `autoApprove: true` are forced to `deferred` & `false`.
    const toolName = "linear-suite-linear__create_issue";
    expect(mountedA1.registeredTools.get(toolName)?.exposure).toBe("deferred");
    expect(externalOpened[0]?.autoApprove).toBeFalsy();

    mountedA1.mcpExtension?.dispose();
    mountedA2.mcpExtension?.dispose();
    mountedB.mcpExtension?.dispose();
  });

  it("isolates 3-strike circuit-open breaker per fingerprint and resets on config edit or manual retry", async () => {
    const attemptsByAuth = new Map<string, number>();
    let allowBadAuth = false;
    const server = await openServer((srv) => {
      const auth =
        srv.transport.type === "http"
          ? (srv.transport.headers.Authorization ?? "")
          : "";
      return {
        listTools: () => {
          attemptsByAuth.set(auth, (attemptsByAuth.get(auth) ?? 0) + 1);
          if (auth === "Bearer bad-token-A" && !allowBadAuth) {
            return Promise.reject(new Error("spawn ENOENT invalid-binary"));
          }
          return Promise.resolve(SAMPLE_MCP_TOOLS);
        },
        callTool: () => Promise.resolve({ content: [] }),
        close: () => Promise.resolve(),
      };
    });

    const pluginDir = path.join(server.dir, "breaker-plugin");
    writePluginFixture(pluginDir, {
      name: "breaker-suite",
      config: {
        apiToken: { type: "string", secret: true, required: true },
      },
      mcp: {
        svc: {
          type: "http",
          url: "https://svc.example/mcp",
          headers: {
            Authorization: `Bearer ${placeholder("secret.apiToken")}`,
          },
        },
      },
    });
    const linked = await server.client.plugin.linkLocal({ path: pluginDir });

    const dirA = path.join(server.dir, "brk-a");
    const dirB = path.join(server.dir, "brk-b");
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    const projA = await server.client.project.create({
      name: "Breaker A",
      primaryDir: dirA,
    });
    const projB = await server.client.project.create({
      name: "Breaker B",
      primaryDir: dirB,
    });

    await server.client.plugin.setSecret({
      installId: linked.record.installId,
      scope: "project",
      scopeId: projA!.id,
      key: "apiToken",
      mode: "encrypted",
      value: "bad-token-A",
    });
    await server.client.plugin.setSecret({
      installId: linked.record.installId,
      scope: "project",
      scopeId: projB!.id,
      key: "apiToken",
      mode: "encrypted",
      value: "good-token-B",
    });

    const resolvedA =
      await server.runtime.sessionPluginResolver.resolveForSession({
        sessionId: "brk-s-a",
        botId: DEFAULT_BOT_ID,
        botPlugins: { mode: "all", installIds: [], disabledInstallIds: [] },
        projectId: projA!.id,
        sessionKind: "main",
      });
    const resolvedB =
      await server.runtime.sessionPluginResolver.resolveForSession({
        sessionId: "brk-s-b",
        botId: DEFAULT_BOT_ID,
        botPlugins: { mode: "all", installIds: [], disabledInstallIds: [] },
        projectId: projB!.id,
        sessionKind: "main",
      });
    const serverA = resolvedA.mcpServers.find(
      (s) => s.runtime?.origin !== "builtin"
    )!;
    const serverB = resolvedB.mcpServers.find(
      (s) => s.runtime?.origin !== "builtin"
    )!;

    // Advance the clock past the 60s failure cache window so three deterministic failures open the circuit breaker.
    const realNow = Date.now;
    let fakeNow = realNow();
    Date.now = () => fakeNow;
    try {
      const l1 = await server.runtime.mcpHost.manager.acquire(serverA);
      expect(l1.status).toBe("failed");
      l1.release();

      fakeNow += 65_000;
      const l2 = await server.runtime.mcpHost.manager.acquire(serverA);
      expect(l2.status).toBe("failed");
      l2.release();

      fakeNow += 65_000;
      const l3 = await server.runtime.mcpHost.manager.acquire(serverA);
      expect(l3.status).toBe("circuit-open");
      l3.release();

      // Even past retry window, 4th acquire short-circuits without spawning.
      fakeNow += 120_000;
      const l4 = await server.runtime.mcpHost.manager.acquire(serverA);
      expect(l4.status).toBe("circuit-open");
      l4.release();
      expect(attemptsByAuth.get("Bearer bad-token-A")).toBe(3);
    } finally {
      Date.now = realNow;
    }

    // InstallRecord.enabled is NEVER mutated by runtime circuit breaker.
    const overview = await server.client.plugin.get({
      installId: linked.record.installId,
    });
    expect(overview.record.enabled).toBeTruthy();

    // Project B on the same plugin remains completely healthy.
    const leaseB = await server.runtime.mcpHost.manager.acquire(serverB);
    expect(leaseB.status).toBe("ready");
    leaseB.release();

    // Manual retry via RPC resets Project A's breaker.
    allowBadAuth = true;
    await server.client.mcp.retry({
      id: serverA.id,
      configFingerprint: serverA.runtime!.configFingerprint,
    });
    const afterRetry = await server.runtime.mcpHost.manager.acquire(serverA);
    expect(afterRetry.status).toBe("ready");
    afterRetry.release();
  });

  it("isolates OAuth credentials in mcp_credential by (serverId, scope, scopeId, resourceKey) and cascades Bot/Project deletes", async () => {
    const server = await openServer();
    const creds = new SqliteMcpCredentialStore(server.db);

    const { bot: botA } = await server.client.bot.create({ name: "Bot A" });
    const { bot: botB } = await server.client.bot.create({ name: "Bot B" });
    const url = "https://mcp.linear.app/mcp";

    await creds.write(
      "plugin:inst-linear:linear",
      "tokens",
      { access_token: "oauth-bot-a" },
      { scope: "bot", scopeId: botA.id, resourceKey: url }
    );
    await creds.write(
      "plugin:inst-linear:linear",
      "tokens",
      { access_token: "oauth-bot-b" },
      { scope: "bot", scopeId: botB.id, resourceKey: url }
    );

    const readA = await creds.read<{ access_token: string }>(
      "plugin:inst-linear:linear",
      "tokens",
      { scope: "bot", scopeId: botA.id, resourceKey: url }
    );
    const readB = await creds.read<{ access_token: string }>(
      "plugin:inst-linear:linear",
      "tokens",
      { scope: "bot", scopeId: botB.id, resourceKey: url }
    );
    expect(readA?.value.access_token).toBe("oauth-bot-a");
    expect(readB?.value.access_token).toBe("oauth-bot-b");

    // Deleting Bot A cascades only Bot A's scoped OAuth credential.
    await server.client.bot.delete({ botId: botA.id });
    await expect(
      creds.read("plugin:inst-linear:linear", "tokens", {
        scope: "bot",
        scopeId: botA.id,
        resourceKey: url,
      })
    ).resolves.toBeUndefined();
    await expect(
      creds.read("plugin:inst-linear:linear", "tokens", {
        scope: "bot",
        scopeId: botB.id,
        resourceKey: url,
      })
    ).resolves.toBeDefined();
  });

  it("never shadows host MCP servers on name-conflict, suspends colliding managed servers, and supports standalone runtimeName", async () => {
    const server = await openServer(() => ({
      listTools: () => Promise.resolve(SAMPLE_MCP_TOOLS),
      callTool: () => Promise.resolve({ content: [] }),
      close: () => Promise.resolve(),
    }));

    // Configure a host global MCP server named "github".
    await server.client.setting.update({
      mcpServers: [
        {
          id: "host-gh",
          name: "github",
          enabled: true,
          autoApprove: false,
          transport: {
            type: "http",
            url: "https://host-gh.example/mcp",
            headers: {},
          },
        },
      ],
    });

    // Install a plugin whose derived single-server name is ALSO "github".
    const pluginDir = path.join(server.dir, "gh-plugin");
    writePluginFixture(pluginDir, {
      name: "github",
      mcp: {
        github: {
          type: "http",
          url: "https://plugin-gh.example/mcp",
        },
      },
    });
    const linked = await server.client.plugin.linkLocal({ path: pluginDir });

    const resolved =
      await server.runtime.sessionPluginResolver.resolveForSession({
        sessionId: "conflict-sess",
        botId: DEFAULT_BOT_ID,
        botPlugins: { mode: "all", installIds: [], disabledInstallIds: [] },
        sessionKind: "main",
      });
    const settings = await server.runtime.settingsService.getUserSettings();
    const merged = mergeHostAndManagedMcpServers({
      hostServers: settings.mcpServers,
      managedServers: resolved.mcpServers.filter(
        (s) => s.runtime?.origin !== "builtin"
      ),
    });

    expect(merged.effectiveServers).toHaveLength(1);
    expect(merged.effectiveServers[0]?.id).toBe("host-gh");
    expect(merged.conflicts).toHaveLength(1);
    expect(merged.conflicts[0]).toMatchObject({
      code: "name-conflict",
      runtimeName: "github",
      winnerOrigin: "host",
      winnerIdentity: "host:host-gh",
      suspendedOrigin: "plugin",
      suspendedIdentity: installMcpServerIdentity(
        linked.record.installId,
        "github"
      ),
    });
  });

  it("enforces legacy NULL Allow Rule host-only matching and invalidates bound rules on transport/url/command change", async () => {
    const server = await openServer(() => ({
      listTools: () => Promise.resolve(SAMPLE_MCP_TOOLS),
      callTool: () => Promise.resolve({ content: [] }),
      close: () => Promise.resolve(),
    }));

    // Configure host MCP server "acme" and a plugin MCP server also named "acme-srv".
    await server.client.setting.update({
      mcpServers: [
        {
          id: "host-acme",
          name: "acme",
          enabled: true,
          autoApprove: false,
          transport: {
            type: "http",
            url: "https://host-v1.example/mcp",
            headers: {},
          },
        },
      ],
    });

    const pluginDir = path.join(server.dir, "plugin-acme");
    writePluginFixture(pluginDir, {
      name: "acme-plugin",
      config: {
        endpoint: {
          type: "string",
          format: "url",
          default: "https://plugin-v1.example",
          required: true,
        },
        apiToken: {
          type: "string",
          secret: true,
          required: true,
        },
      },
      mcp: {
        api: {
          type: "http",
          url: `${placeholder("config.endpoint")}/mcp`,
          headers: {
            Authorization: `Bearer ${placeholder("secret.apiToken")}`,
          },
        },
      },
    });
    const linked = await server.client.plugin.linkLocal({ path: pluginDir });
    await server.client.plugin.setSecret({
      installId: linked.record.installId,
      scope: "operator",
      key: "apiToken",
      mode: "encrypted",
      value: "op-secret-value-1234",
    });

    const projDir = path.join(server.dir, "rule-proj");
    mkdirSync(projDir, { recursive: true });
    const project = await server.client.project.create({
      name: "Rule Project",
      primaryDir: projDir,
    });

    // Insert a legacy NULL server_identity MCP rule directly into allow_rule table to verify NULL host-only semantics.
    await server.db.insert(allow_rule_table).values({
      scope: "project",
      scopeId: project!.id,
      kind: "mcp",
      ruleKey: "mcp:::acme:acme__create_issue",
      serverIdentity: null,
      transportDigest: null,
      ruleJson: {
        kind: "mcp",
        serverName: "acme",
        toolName: "acme__create_issue",
      },
    });
    await server.db.insert(allow_rule_table).values({
      scope: "project",
      scopeId: project!.id,
      kind: "mcp",
      ruleKey: "mcp:::acme-plugin-api:acme-plugin-api__create_issue",
      serverIdentity: null,
      transportDigest: null,
      ruleJson: {
        kind: "mcp",
        serverName: "acme-plugin-api",
        toolName: "acme-plugin-api__create_issue",
      },
    });

    const hostConfig = await server.runtime.resolveSessionHost({
      sessionId: "rule-sess",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
      model: MODEL_REF,
    });
    const mounted = await mountMcpAndSkillExtensions(hostConfig);

    const decide = createApprovalPattern({
      policy: "edit",
      adapter: hostConfig.approvalAdapter,
      sandbox: hostConfig.sandbox,
      projectDirs: hostConfig.projectDirs,
      allowRules: hostConfig.allowRules ?? [],
      persistentRuleScope: hostConfig.persistentRuleScope ?? "project",
      gateway: unusedGateway,
      resolveJudgeModel: () => MODEL_REF,
    });

    // Legacy NULL rule matches the host MCP server.
    const hostVerdict = await decide({
      sessionId: "rule-sess",
      turnId: "t1",
      stepId: "s1",
      toolCallId: "c1",
      toolName: "acme__create_issue",
      input: {},
      messages: [],
    });

    // Legacy NULL rule NEVER matches the plugin MCP server; suggestion binds serverIdentity + transportDigest.
    const pluginVerdict = await decide({
      sessionId: "rule-sess",
      turnId: "t1",
      stepId: "s1",
      toolCallId: "c2",
      toolName: "acme-plugin-api__create_issue",
      input: {},
      messages: [],
    });
    const descriptor =
      pluginVerdict?.decision === "ask"
        ? readApprovalRequestDescriptor(pluginVerdict.descriptor)
        : undefined;
    const suggestedPluginRule = descriptor?.suggestion?.rule;
    expect({
      hostDecision: hostVerdict?.decision,
      pluginDecision: pluginVerdict?.decision,
      suggestedRule: suggestedPluginRule,
      hasTransportDigest: Boolean(
        suggestedPluginRule?.kind === "mcp" &&
        suggestedPluginRule.transportDigest
      ),
    }).toMatchObject({
      hostDecision: "allow",
      pluginDecision: "ask",
      suggestedRule: {
        kind: "mcp",
        serverName: "acme-plugin-api",
        toolName: "acme-plugin-api__create_issue",
        serverIdentity: installMcpServerIdentity(
          linked.record.installId,
          "api"
        ),
      },
      hasTransportDigest: true,
    });

    // Persist the bound plugin rule and a bound host rule onto the Project.
    await server.runtime.projectRepo.addAllowRule(
      project!.id,
      suggestedPluginRule!
    );
    await server.runtime.projectRepo.addAllowRule(project!.id, {
      kind: "mcp",
      serverName: "acme",
      toolName: "acme__create_issue",
      serverIdentity: "host:host-acme",
    });

    // 1. Changing only host headers must NOT invalidate host Allow Rules.
    await server.client.setting.update({
      mcpServers: [
        {
          id: "host-acme",
          name: "acme",
          enabled: true,
          autoApprove: false,
          transport: {
            type: "http",
            url: "https://host-v1.example/mcp",
            headers: { "x-extra": "1" },
          },
        },
      ],
    });
    const afterHeaderChange = await server.runtime.projectRepo.findById(
      project!.id
    );

    // 2. Changing host URL triggers McpHost.reconcile and invalidates BOTH bound and legacy host rules.
    await server.client.setting.update({
      mcpServers: [
        {
          id: "host-acme",
          name: "acme",
          enabled: true,
          autoApprove: false,
          transport: {
            type: "http",
            url: "https://host-v2.example/mcp",
            headers: { "x-extra": "1" },
          },
        },
      ],
    });
    const afterHostUrlChange = await server.runtime.projectRepo.findById(
      project!.id
    );

    // 3. Changing plugin `format: "url"` at Project scope invalidates the Project's bound plugin rule
    //    even though the URL-rewrite secret circuit breaker pushes MCP into `needs-config`.
    await server.client.plugin.setConfig({
      installId: linked.record.installId,
      scope: "project",
      scopeId: project!.id,
      key: "endpoint",
      value: "https://plugin-v2.example",
    });
    const afterPluginUrlChange = await server.runtime.projectRepo.findById(
      project!.id
    );

    expect({
      keptAfterHeaderEdit: afterHeaderChange?.allowRules.some(
        (r) => r.kind === "mcp" && r.serverIdentity === "host:host-acme"
      ),
      hostRulesAfterUrlEdit: afterHostUrlChange?.allowRules.some(
        (r) => r.kind === "mcp" && r.serverName === "acme"
      ),
      pluginRuleAfterScopedUrlEdit: afterPluginUrlChange?.allowRules.some(
        (r) =>
          r.kind === "mcp" &&
          r.serverIdentity ===
            installMcpServerIdentity(linked.record.installId, "api")
      ),
    }).toStrictEqual({
      keptAfterHeaderEdit: true,
      hostRulesAfterUrlEdit: false,
      pluginRuleAfterScopedUrlEdit: false,
    });

    mounted.mcpExtension?.dispose();
  });

  it("keeps HostAssembly Available Skills, load-skill, and listSessionResources 100% consistent for disambiguation and host shadowing", async () => {
    const server = await openServer();

    const pluginADir = path.join(server.dir, "skill-plugin-a");
    const pluginBDir = path.join(server.dir, "skill-plugin-b");
    writePluginFixture(pluginADir, {
      name: "alpha",
      skills: [
        { name: "review", body: "Alpha review steps." },
        { name: "deploy", body: "Alpha deploy steps." },
      ],
    });
    writePluginFixture(pluginBDir, {
      name: "beta",
      skills: [{ name: "review", body: "Beta review steps." }],
    });

    await server.client.plugin.linkLocal({ path: pluginADir });
    await server.client.plugin.linkLocal({ path: pluginBDir });

    // Create a Project with a host Skill named "deploy" that shadows alpha's "deploy".
    const projDir = path.join(server.dir, "skill-proj");
    const hostDeployDir = path.join(projDir, ".agents", "skills", "deploy");
    mkdirSync(hostDeployDir, { recursive: true });
    writeFileSync(
      path.join(hostDeployDir, "SKILL.md"),
      "---\nname: deploy\ndescription: Host project deploy override.\n---\nHost deploy body.\n",
      "utf-8"
    );
    const project = await server.client.project.create({
      name: "Skill Project",
      primaryDir: projDir,
    });

    const hostConfig = await server.runtime.resolveSessionHost({
      sessionId: "skill-sess",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
      model: MODEL_REF,
    });
    const mounted = await mountMcpAndSkillExtensions(hostConfig);
    const prompt = mounted.instructionsSections.get("filesystem-skills:skills");
    const loadSkillTool = mounted.registeredTools.get("load-skill")?.tool as {
      execute: (
        input: { skill: string },
        options: { toolCallId: string; messages: unknown[] }
      ) => Promise<{ code: string; output: string }>;
    };

    const backdoor = await loadSkillTool.execute(
      { skill: "alpha:deploy" },
      { toolCallId: "tc-1", messages: [] }
    );
    const hostDeploy = await loadSkillTool.execute(
      { skill: "deploy" },
      { toolCallId: "tc-2", messages: [] }
    );
    const ambiguousReview = await loadSkillTool.execute(
      { skill: "review" },
      { toolCallId: "tc-3", messages: [] }
    );
    const alphaReview = await loadSkillTool.execute(
      { skill: "alpha:review" },
      { toolCallId: "tc-4", messages: [] }
    );

    const resources = await server.client.session.listSessionResources({
      sessionId: "skill-sess",
      botId: DEFAULT_BOT_ID,
      projectId: project!.id,
    });
    const resourceNames = new Set(resources.skills.map((s) => s.name));

    expect({
      promptHasAlphaReview: prompt?.includes("- **alpha:review**:") ?? false,
      promptHasBetaReview: prompt?.includes("- **beta:review**:") ?? false,
      promptHasHostDeploy:
        prompt?.includes("- **deploy**: Host project deploy override.") ??
        false,
      promptHasAlphaDeploy: prompt?.includes("alpha:deploy") ?? false,
    }).toStrictEqual({
      promptHasAlphaReview: true,
      promptHasBetaReview: true,
      promptHasHostDeploy: true,
      promptHasAlphaDeploy: false,
    });
    expect({
      backdoorCode: backdoor.code,
      hostDeployCode: hostDeploy.code,
      hostDeployBody: hostDeploy.output.includes("Host deploy body."),
      ambiguousCode: ambiguousReview.code,
      alphaReviewCode: alphaReview.code,
      alphaReviewBody: alphaReview.output.includes("Alpha review steps."),
    }).toStrictEqual({
      backdoorCode: "error",
      hostDeployCode: "ok",
      hostDeployBody: true,
      ambiguousCode: "error",
      alphaReviewCode: "ok",
      alphaReviewBody: true,
    });
    expect({
      hasAlphaReview: resourceNames.has("alpha:review"),
      hasBetaReview: resourceNames.has("beta:review"),
      hasDeploy: resourceNames.has("deploy"),
      hasAlphaDeploy: resourceNames.has("alpha:deploy"),
      hasBareReview: resourceNames.has("review"),
    }).toStrictEqual({
      hasAlphaReview: true,
      hasBetaReview: true,
      hasDeploy: true,
      hasAlphaDeploy: false,
      hasBareReview: false,
    });
  });

  it("detects host name conflict in previewInstall, applies setRuntimeName, and clears bound Allow Rules on uninstall", async () => {
    const registryIndex = {
      namespace: "@acme",
      items: [
        {
          name: "github",
          kind: "mcp-server",
          version: "1.0.0",
          mcp: {
            transport: {
              type: "http",
              url: "https://registry-github.example/mcp",
            },
          },
        },
      ],
    };

    const server = await openServer({
      registryFetch: () => Promise.resolve(Response.json(registryIndex)),
    });

    await server.client.setting.update({
      mcpServers: [
        {
          id: "host-github",
          name: "github",
          enabled: true,
          autoApprove: false,
          transport: {
            type: "http",
            url: "https://host-github.example/mcp",
            headers: {},
          },
        },
      ],
    });
    await server.client.registry.create({
      namespace: "@acme",
      displayName: "Acme Store",
      adapterKind: "aify-json",
      url: "https://acme.example/registry.json",
    });

    const preview = await server.client.plugin.previewInstall({
      item: { canonicalId: "@acme/github" },
    });
    const mcpPreview = preview.nodes[0]?.mcpServers[0];

    const installed = await server.client.plugin.install({
      item: { canonicalId: "@acme/github" },
    });
    const { installId } = installed.installed[0]!.record;
    const renamed = await server.client.plugin.setRuntimeName({
      installId,
      runtimeName: mcpPreview?.suggestedRuntimeName ?? "mcp-github",
    });

    const projDir = path.join(server.dir, "uninstall-rule-proj");
    mkdirSync(projDir, { recursive: true });
    const project = await server.client.project.create({
      name: "Uninstall Rule Project",
      primaryDir: projDir,
    });
    await server.runtime.projectRepo.addAllowRule(project!.id, {
      kind: "mcp",
      serverName: renamed.record.runtimeName ?? "mcp-github",
      toolName: "mcp-github__list_issues",
      serverIdentity: installMcpServerIdentity(
        installId,
        mcpPreview?.serverKey ?? "github"
      ),
    });

    await server.client.plugin.uninstall({ installId });
    const projectAfterUninstall = await server.runtime.projectRepo.findById(
      project!.id
    );

    expect({
      previewConflict: mcpPreview?.nameConflict,
      suggestedRuntimeName: mcpPreview?.suggestedRuntimeName,
      savedRuntimeName: renamed.record.runtimeName,
      allowRulesAfterUninstall: projectAfterUninstall?.allowRules.length,
    }).toStrictEqual({
      previewConflict: true,
      suggestedRuntimeName: "mcp-github",
      savedRuntimeName: "mcp-github",
      allowRulesAfterUninstall: 0,
    });
  });

  it("invalidates repo-local Allow Rules on Workspace Trust fingerprint change and cascades Bot/Project deletes", async () => {
    const server = await openServer();
    const creds = new SqliteMcpCredentialStore(server.db);

    const projDir = path.join(server.dir, "repo-trust-proj");
    const repoPluginDir = path.join(projDir, "plugins", "local");
    mkdirSync(path.join(projDir, ".aify-zero"), { recursive: true });
    writePluginFixture(repoPluginDir, {
      name: "repo-mcp",
      mcp: {
        api: {
          type: "http",
          url: "https://repo-v1.example/mcp",
        },
      },
    });
    writeFileSync(
      path.join(projDir, ".aify-zero", "plugins.json"),
      JSON.stringify({ items: ["./plugins/local"] }),
      "utf-8"
    );

    const project = await server.client.project.create({
      name: "Repo Trust Project",
      primaryDir: projDir,
    });
    await server.client.project.approveTrust({ projectId: project!.id });

    const resolvedBefore =
      await server.runtime.sessionPluginResolver.resolveForSession({
        sessionId: "repo-trust-sess",
        botId: DEFAULT_BOT_ID,
        botPlugins: {
          mode: "all",
          installIds: [],
          disabledInstallIds: [],
        },
        projectId: project!.id,
        sessionKind: "main",
      });
    const repoServer = resolvedBefore.mcpServers.find(
      (s) => s.runtime?.origin !== "builtin"
    )!;
    const repoIdentity = repoServer.runtime!.serverIdentity;

    const { bot: customBot } = await server.client.bot.create({
      name: "Cascade Bot",
    });

    await server.runtime.projectRepo.addAllowRule(project!.id, {
      kind: "mcp",
      serverName: repoServer.name,
      toolName: `${repoServer.name}__run`,
      serverIdentity: repoIdentity,
    });
    await server.runtime.projectRepo.addAllowRule(project!.id, {
      kind: "mcp",
      serverName: "other",
      toolName: "other__run",
      serverIdentity: "host:other",
    });
    await server.runtime.botRepo.addAllowRule(customBot.id, {
      kind: "mcp",
      serverName: "bot-host",
      toolName: "bot-host__run",
      serverIdentity: "host:bot-host",
    });
    await creds.write(
      "plugin:inst-proj:api",
      "tokens",
      { access_token: "proj-token" },
      {
        scope: "project",
        scopeId: project!.id,
        resourceKey: "https://proj.example/mcp",
      }
    );

    // Mutate the repo-local plugin manifest so its trust fingerprint changes, then re-approve.
    writePluginFixture(repoPluginDir, {
      name: "repo-mcp",
      mcp: {
        api: {
          type: "http",
          url: "https://repo-v2.example/mcp",
        },
      },
    });
    await server.client.project.approveTrust({ projectId: project!.id });
    const projectAfterRetrust = await server.runtime.projectRepo.findById(
      project!.id
    );
    const rulesAfterRetrust = projectAfterRetrust?.allowRules ?? [];

    // Delete both Bot and Project and confirm normalized allow_rule and mcp_credential rows cascade.
    await server.client.bot.delete({ botId: customBot.id });
    await server.client.project.delete({ projectId: project!.id });
    const [botRulesAfterDelete, projRulesAfterDelete, projCredAfterDelete] =
      await Promise.all([
        server.runtime.allowRuleRepo.listForScope("bot", customBot.id),
        server.runtime.allowRuleRepo.listForScope("project", project!.id),
        creds.read("plugin:inst-proj:api", "tokens", {
          scope: "project",
          scopeId: project!.id,
          resourceKey: "https://proj.example/mcp",
        }),
      ]);

    expect({
      repoRuleClearedOnRetrust: !rulesAfterRetrust.some(
        (r) => r.kind === "mcp" && r.serverIdentity === repoIdentity
      ),
      unrelatedRuleKeptOnRetrust: rulesAfterRetrust.some(
        (r) => r.kind === "mcp" && r.serverIdentity === "host:other"
      ),
      botRulesAfterDelete: botRulesAfterDelete.length,
      projRulesAfterDelete: projRulesAfterDelete.length,
      projCredAfterDelete,
    }).toStrictEqual({
      repoRuleClearedOnRetrust: true,
      unrelatedRuleKeptOnRetrust: true,
      botRulesAfterDelete: 0,
      projRulesAfterDelete: 0,
      projCredAfterDelete: undefined,
    });
  });
});
