import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { AgentSession, createSessionAgent } from "@workspace/agent";
import { CUSTOM_BOT_TOOL_GROUPS } from "@workspace/agent-client";
import { ARTIFACT_HTML_SKILL_NAME } from "@workspace/agent/skill";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { SqliteMcpCredentialStore } from "../src/mcp/credentials";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

async function writeSkillFile(
  root: string,
  skillDir: string,
  source: string
): Promise<string> {
  const location = path.join(root, skillDir, "SKILL.md");
  await mkdir(path.dirname(location), { recursive: true });
  await writeFile(location, source);
  return location;
}

describe("Capabilities global skills and MCP assignment", () => {
  let tempHome = "";
  let server: TestServer | undefined;

  beforeEach(async () => {
    tempHome = await realpath(
      await mkdtemp(path.join(tmpdir(), "aify-capabilities-home-"))
    );
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
    await rm(tempHome, { recursive: true, force: true });
  });

  test("lists host global skills and Built-in Skills with origin, roots, and override metadata", async () => {
    await writeSkillFile(
      path.join(tempHome, ".aify-studio", "skills"),
      "alpha",
      "---\nname: alpha\ndescription: Alpha global skill.\n---\n# Alpha body\n"
    );
    await writeSkillFile(
      path.join(tempHome, ".agents", "skills"),
      ARTIFACT_HTML_SKILL_NAME,
      "---\nname: artifact-html\ndescription: User override.\n---\n# Override\n"
    );

    server = await createTestServer("aify-cap-skills-", {
      skillHomeDir: tempHome,
    });

    const result = await server.client.skill.listGlobal();

    expect(result.roots).toStrictEqual([
      {
        dir: ".aify-studio",
        path: path.join(tempHome, ".aify-studio", "skills"),
        exists: true,
      },
      {
        dir: ".agents",
        path: path.join(tempHome, ".agents", "skills"),
        exists: true,
      },
      {
        dir: ".claude",
        path: path.join(tempHome, ".claude", "skills"),
        exists: false,
      },
    ]);

    const alpha = result.skills.find(
      (skill) => skill.name === "alpha" && skill.origin.kind === "host"
    );
    expect(alpha).toMatchObject({
      name: "alpha",
      description: "Alpha global skill.",
      content: "# Alpha body\n",
      origin: { kind: "host", dir: ".aify-studio" },
      enabled: true,
      toggleable: true,
      dirPath: path.join(tempHome, ".aify-studio", "skills", "alpha"),
    });

    const builtin = result.skills.find(
      (skill) =>
        skill.name === ARTIFACT_HTML_SKILL_NAME &&
        skill.origin.kind === "builtin"
    );
    expect(builtin).toMatchObject({
      name: ARTIFACT_HTML_SKILL_NAME,
      origin: { kind: "builtin" },
      enabled: true,
      toggleable: false,
      overriddenBy: { kind: "host", dir: ".agents" },
    });
  });

  test("clears Built-in Skill overriddenBy when the overriding global skill is disabled", async () => {
    await writeSkillFile(
      path.join(tempHome, ".agents", "skills"),
      ARTIFACT_HTML_SKILL_NAME,
      "---\nname: artifact-html\ndescription: User override.\n---\n# Override\n"
    );

    server = await createTestServer("aify-cap-override-", {
      skillHomeDir: tempHome,
    });

    const toggled = await server.client.skill.setGlobalEnabled({
      name: ARTIFACT_HTML_SKILL_NAME,
      enabled: false,
    });
    expect(toggled.disabledGlobalSkills).toContain(ARTIFACT_HTML_SKILL_NAME);

    const after = await server.client.skill.listGlobal();
    const builtinAfter = after.skills.find(
      (skill) =>
        skill.name === ARTIFACT_HTML_SKILL_NAME &&
        skill.origin.kind === "builtin"
    );
    expect(builtinAfter).toMatchObject({
      name: ARTIFACT_HTML_SKILL_NAME,
      enabled: true,
      toggleable: false,
    });
    expect(builtinAfter?.overriddenBy).toBeUndefined();
  });

  test("toggles global skills idempotently and keeps disabledGlobalSkills across unrelated patches", async () => {
    server = await createTestServer("aify-cap-idempotent-", {
      skillHomeDir: tempHome,
    });
    await server.runtime.botService.ensureDefaultBot();

    const firstDisable = await server.client.skill.setGlobalEnabled({
      name: "only-global",
      enabled: false,
    });
    const secondDisable = await server.client.skill.setGlobalEnabled({
      name: "only-global",
      enabled: false,
    });
    await server.client.skill.setGlobalEnabled({
      name: "shared",
      enabled: false,
    });
    expect(secondDisable.disabledGlobalSkills).toStrictEqual(
      firstDisable.disabledGlobalSkills
    );

    await server.client.setting.update({ language: "zh-CN" });
    const settings = await server.client.setting.get();
    expect(settings.disabledGlobalSkills).toStrictEqual([
      "only-global",
      "shared",
    ]);
  });

  test("serializes concurrent global skill toggles and trims input names", async () => {
    server = await createTestServer("aify-cap-concurrent-", {
      skillHomeDir: tempHome,
    });
    await server.runtime.botService.ensureDefaultBot();

    await Promise.all([
      server.client.skill.setGlobalEnabled({
        name: " alpha ",
        enabled: false,
      }),
      server.client.skill.setGlobalEnabled({
        name: "beta",
        enabled: false,
      }),
    ]);

    const afterDisable = await server.client.setting.get();
    expect(afterDisable.disabledGlobalSkills).toStrictEqual(["alpha", "beta"]);

    const afterEnable = await server.client.skill.setGlobalEnabled({
      name: " alpha ",
      enabled: true,
    });
    expect(afterEnable).toStrictEqual({
      name: "alpha",
      enabled: true,
      disabledGlobalSkills: ["beta"],
    });
  });

  test("filters session resources and Run assembly without touching Bot or Built-in skills", async () => {
    await writeSkillFile(
      path.join(tempHome, ".agents", "skills"),
      "shared",
      "---\nname: shared\ndescription: Global shared.\n---\nGlobal body\n"
    );
    await writeSkillFile(
      path.join(tempHome, ".agents", "skills"),
      "only-global",
      "---\nname: only-global\ndescription: Only global.\n---\nOnly global body\n"
    );

    server = await createTestServer("aify-cap-toggle-", {
      skillHomeDir: tempHome,
    });
    await server.runtime.botService.ensureDefaultBot();

    const { bot } = await server.client.bot.create({
      name: "Skill Bot",
      toolGroups: { ...CUSTOM_BOT_TOOL_GROUPS, subagent: false },
      skills: {
        globalMode: "selected",
        globalNames: ["shared", "only-global"],
      },
    });
    await writeSkillFile(
      path.join(server.runtime.paths.getBotSkillsDir(bot.id)),
      "shared",
      "---\nname: shared\ndescription: Bot private shared.\n---\nBot body\n"
    );
    await server.client.skill.setGlobalEnabled({
      name: "only-global",
      enabled: false,
    });
    await server.client.skill.setGlobalEnabled({
      name: "shared",
      enabled: false,
    });

    const botSkills = await server.client.bot.listSkills({ botId: bot.id });
    expect(botSkills.disabledGlobalSkills).toStrictEqual([
      "only-global",
      "shared",
    ]);
    expect(botSkills.globalSkills.map((skill) => skill.name)).toContain(
      "only-global"
    );

    const resources = await server.client.session.listSessionResources({
      sessionId: "uncreated-preview",
      botId: bot.id,
    });
    expect(resources.skills.map((skill) => skill.name)).toStrictEqual([
      "shared",
      ARTIFACT_HTML_SKILL_NAME,
    ]);

    await server.client.setting.update({
      providers: [
        {
          id: "fake",
          name: "Fake",
          protocol: "openai-chat",
          baseURL: "https://fake.example.com/v1",
          apiKey: "sk-test",
          active: true,
          models: [{ id: "fake-model", name: "Fake", active: true }],
        },
      ],
    });
    const host = await server.runtime.resolveSessionHost({
      sessionId: "assembly-cap-s1",
      botId: bot.id,
      model: { providerId: "fake", modelId: "fake-model" },
    });
    const agent = await createSessionAgent({
      ...host,
      sessionId: "assembly-cap-s1",
      store: server.runtime.store,
      session: new AgentSession({ turns: [] }),
      model: host.model ?? {
        ref: { providerId: "fake", modelId: "fake-model" },
      },
      approvalPolicy: "edit",
    });
    const skillsSection =
      agent.context.instructionsSections
        .find((section) => section.id === "filesystem-skills:skills")
        ?.render() ?? "";
    await agent.dispose();
    expect(
      !skillsSection.includes("**only-global**") &&
        skillsSection.includes("**shared**: Bot private shared.") &&
        skillsSection.includes(`**${ARTIFACT_HTML_SKILL_NAME}**`) &&
        !skillsSection.includes("Bot body") &&
        !skillsSection.includes("Global body") &&
        !skillsSection.includes("Only global body")
    ).toBeTruthy();

    await server.client.skill.setGlobalEnabled({
      name: "only-global",
      enabled: true,
    });
    const restored = await server.client.session.listSessionResources({
      sessionId: "uncreated-preview",
      botId: bot.id,
    });
    expect(restored.skills.map((skill) => skill.name)).toContain("only-global");
  });

  test("rejects assigning a global MCP Server to a Bot that owns a private MCP Server with the same name", async () => {
    server = await createTestServer("aify-cap-mcp-conflict-", {
      skillHomeDir: tempHome,
    });
    await server.runtime.botService.ensureDefaultBot();

    await server.client.setting.update({
      mcpServers: [
        {
          id: "global-docs",
          name: "docs",
          enabled: true,
          autoApprove: false,
          transport: { type: "http", url: "https://global.example.com/mcp" },
        },
      ],
    });

    const { bot } = await server.client.bot.create({
      name: "Conflict Bot",
      mcp: {
        globalMode: "selected",
        globalServerIds: [],
        servers: [
          {
            id: "bot-docs",
            name: "docs",
            enabled: true,
            autoApprove: false,
            transport: { type: "http", url: "https://bot.example.com/mcp" },
          },
        ],
      },
    });

    await expect(
      server.client.bot.updateGlobalMcp({
        botId: bot.id,
        globalMode: "selected",
        globalServerIds: ["global-docs"],
      })
    ).rejects.toMatchObject({
      code: "MCP_SERVER_DUPLICATE",
      data: { kind: "duplicate-name", value: "docs" },
    });

    const assignments = await server.client.bot.listCapabilityAssignments();
    const row = assignments.bots.find((entry) => entry.id === bot.id);
    expect(row?.mcp).toStrictEqual({
      globalMode: "selected",
      globalServerIds: [],
    });
    expect("servers" in (row?.mcp ?? {})).toBeFalsy();
  });

  test("recovers serialized settings writes after a rejected update", async () => {
    server = await createTestServer("aify-cap-write-recover-", {
      skillHomeDir: tempHome,
    });
    await server.runtime.botService.ensureDefaultBot();

    const [dupResult, toggleResult, langResult] = await Promise.allSettled([
      server.client.setting.update({
        mcpServers: [
          {
            id: "dup-1",
            name: "dup",
            enabled: true,
            autoApprove: false,
            transport: { type: "http", url: "https://one.example.com/mcp" },
          },
          {
            id: "dup-2",
            name: "dup",
            enabled: true,
            autoApprove: false,
            transport: { type: "http", url: "https://two.example.com/mcp" },
          },
        ],
      }),
      server.client.skill.setGlobalEnabled({ name: "gamma", enabled: false }),
      server.client.setting.update({ language: "zh-CN" }),
    ]);

    expect(dupResult).toMatchObject({
      status: "rejected",
      reason: { code: "MCP_SERVER_DUPLICATE" },
    });
    expect([toggleResult.status, langResult.status]).toStrictEqual([
      "fulfilled",
      "fulfilled",
    ]);

    const settings = await server.client.setting.get();
    expect({
      disabledGlobalSkills: settings.disabledGlobalSkills,
      language: settings.language,
    }).toStrictEqual({
      disabledGlobalSkills: ["gamma"],
      language: "zh-CN",
    });
  });

  test("preserves Bot private MCP servers, secrets, and OAuth tokens on updateGlobalMcp and rejects globalMode=all conflicts", async () => {
    server = await createTestServer("aify-cap-mcp-secrets-", {
      skillHomeDir: tempHome,
    });
    await server.runtime.botService.ensureDefaultBot();

    await server.client.setting.update({
      mcpServers: [
        {
          id: "global-docs",
          name: "docs",
          enabled: true,
          autoApprove: false,
          transport: { type: "http", url: "https://global.example.com/mcp" },
        },
        {
          id: "global-other",
          name: "other",
          enabled: true,
          autoApprove: false,
          transport: { type: "http", url: "https://other.example.com/mcp" },
        },
      ],
    });

    const botSecret = "super-secret-bot-key";
    const headerSecret = "priv-header-secret";
    const stdioSecret = "stdio-secret-val";
    const oauthSecret = "oauth-secret-tok";

    const { bot } = await server.client.bot.create({
      name: "Secret Bot",
      env: { BOT_API_KEY: botSecret },
      mcp: {
        globalMode: "selected",
        globalServerIds: [],
        servers: [
          {
            id: "bot-oauth",
            name: "docs",
            enabled: true,
            autoApprove: false,
            transport: {
              type: "http",
              url: "https://bot.example.com/mcp",
              headers: { Authorization: `Bearer ${headerSecret}` },
            },
          },
          {
            id: "bot-stdio",
            name: "priv-stdio",
            enabled: true,
            autoApprove: false,
            transport: {
              type: "stdio",
              command: "node",
              args: ["server.js"],
              env: { STDIO_SECRET: stdioSecret },
            },
          },
        ],
      },
    });

    const credentials = new SqliteMcpCredentialStore(server.db);
    await credentials.write("bot-oauth", "tokens", {
      access_token: oauthSecret,
      token_type: "bearer",
    });

    const assignments = await server.client.bot.listCapabilityAssignments();
    const assignmentsJson = JSON.stringify(assignments);
    const assignedBot = assignments.bots.find((entry) => entry.id === bot.id);
    expect({
      hasAnySecret: [botSecret, headerSecret, stdioSecret, oauthSecret].some(
        (secret) => assignmentsJson.includes(secret)
      ),
      hasEnv: "env" in (assignedBot ?? {}),
      hasServers: "servers" in (assignedBot?.mcp ?? {}),
    }).toStrictEqual({
      hasAnySecret: false,
      hasEnv: false,
      hasServers: false,
    });

    const updated = await server.client.bot.updateGlobalMcp({
      botId: bot.id,
      globalMode: "selected",
      globalServerIds: ["global-other", "global-other"],
    });
    const updatedJson = JSON.stringify(updated);
    expect({
      mcp: updated.mcp,
      hasAnySecret: [botSecret, headerSecret, stdioSecret, oauthSecret].some(
        (secret) => updatedJson.includes(secret)
      ),
      hasServers: "servers" in updated.mcp,
    }).toStrictEqual({
      mcp: { globalMode: "selected", globalServerIds: ["global-other"] },
      hasAnySecret: false,
      hasServers: false,
    });

    const reloaded = await server.client.bot.get({ botId: bot.id });
    const storedToken = await credentials.read<{ access_token: string }>(
      "bot-oauth",
      "tokens"
    );
    expect({
      envKeys: reloaded.bot.envKeys,
      privateServerIds: reloaded.bot.mcp.servers.map((row) => row.id),
      globalServerIds: reloaded.bot.mcp.globalServerIds,
      token: storedToken?.value.access_token,
    }).toStrictEqual({
      envKeys: ["BOT_API_KEY"],
      privateServerIds: ["bot-oauth", "bot-stdio"],
      globalServerIds: ["global-other"],
      token: oauthSecret,
    });

    await expect(
      server.client.bot.updateGlobalMcp({
        botId: bot.id,
        globalMode: "all",
        globalServerIds: [],
      })
    ).rejects.toMatchObject({
      code: "MCP_SERVER_DUPLICATE",
      data: { kind: "duplicate-name", value: "docs" },
    });
  });

  test("applies disabledGlobalSkills in legacy GET /skills endpoint", async () => {
    await writeSkillFile(
      path.join(tempHome, ".agents", "skills"),
      "legacy-alpha",
      "---\nname: legacy-alpha\ndescription: Legacy check.\n---\n# Body\n"
    );

    server = await createTestServer("aify-cap-legacy-", {
      skillHomeDir: tempHome,
    });
    await server.runtime.botService.ensureDefaultBot();

    await server.client.skill.setGlobalEnabled({
      name: "legacy-alpha",
      enabled: false,
    });
    const disabledList = await server.client.skill.list();
    expect(disabledList.data.map((skill) => skill.name)).not.toContain(
      "legacy-alpha"
    );

    await server.client.skill.setGlobalEnabled({
      name: "legacy-alpha",
      enabled: true,
    });
    const enabledList = await server.client.skill.list();
    expect(enabledList.data.map((skill) => skill.name)).toContain(
      "legacy-alpha"
    );
  });
});
