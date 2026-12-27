import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AgentSession,
  PLUGIN_HOOK_EXTENSION_ID,
  createSessionAgent,
} from "@workspace/agent";
import type { AgentStore } from "@workspace/agent";
import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { afterEach, describe, expect, test } from "vitest";

import { stableHookKey } from "../src/plugin/config/placeholder-engine";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

const tempDirs: string[] = [];
const servers: TestServer[] = [];

async function makeTempDir(prefix = "aify-hook-server-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const placeholder = (ref: string): string => `\${${ref}}`;

const track = (server: TestServer): TestServer => {
  servers.push(server);
  return server;
};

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

async function writeLocalPlugin(
  parentDir: string,
  name: string,
  manifest: Record<string, unknown>
): Promise<string> {
  const dir = join(parentDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "aify-plugin.json"),
    JSON.stringify(
      {
        manifestVersion: 1,
        name,
        version: "1.0.0",
        ...manifest,
      },
      null,
      2
    ),
    "utf-8"
  );
  return dir;
}

describe("server plugin hook wiring and global kill switch", () => {
  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()?.close();
    }
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  test("UserSettings.pluginHooksEnabled defaults to true and survives partial updates", async () => {
    const server = track(await createTestServer("aify-hook-runtime-"));
    const { settingsService } = server.runtime;

    const initial = await settingsService.getUserSettings();
    expect(initial.pluginHooksEnabled).toBeTruthy();

    await settingsService.updateUserSettings({ pluginHooksEnabled: false });
    const afterDisable = await settingsService.getUserSettings();
    expect(afterDisable.pluginHooksEnabled).toBeFalsy();

    await settingsService.updateUserSettings({ memoryEnabled: false });
    const afterOtherPatch = await settingsService.getUserSettings();
    expect({
      pluginHooksEnabled: afterOtherPatch.pluginHooksEnabled,
      memoryEnabled: afterOtherPatch.memoryEnabled,
    }).toStrictEqual({
      pluginHooksEnabled: false,
      memoryEnabled: false,
    });
  });

  test("session-plugins resolves readyHooks, needs-config-blocking, disabledComponents, writableDirs, and operator -> bot -> project ordering", async () => {
    const server = track(await createTestServer("aify-hook-runtime-"));
    const {
      paths,
      installRecordRepo,
      pluginConfigService,
      projectRepo,
      pluginService,
      workspaceTrustService,
      sessionPluginResolver,
    } = server.runtime;

    const pluginsBase = await makeTempDir("aify-local-plugins-");
    const projectDir = await makeTempDir("aify-proj-");

    const opDir = await writeLocalPlugin(pluginsBase, "op-plugin", {
      config: {
        GUARD_TOKEN: { type: "string", secret: true, required: true },
      },
      hooks: {
        PreToolUse: [
          { command: "node", args: ["./anon.js"] },
          {
            id: "strict-guard",
            command: "node",
            args: ["./guard.js"],
            env: { TOKEN: placeholder("secret.GUARD_TOKEN") },
            matcher: "shell",
            onError: "deny",
          },
        ],
      },
    });

    const botDir = await writeLocalPlugin(pluginsBase, "bot-plugin", {
      config: {
        MODE: { type: "string", default: "strict" },
      },
      hooks: {
        PreToolUse: [
          {
            id: "bot-hook",
            command: "node",
            args: ["./bot.js"],
            env: { HOOK_MODE: placeholder("config.MODE") },
          },
        ],
      },
    });

    const repoPluginDir = await writeLocalPlugin(
      join(projectDir, "plugins"),
      "proj-plugin",
      {
        hooks: {
          PreToolUse: [
            {
              id: "proj-hook",
              command: "node",
              args: ["./proj.js"],
            },
          ],
        },
      }
    );
    expect(existsSync(repoPluginDir)).toBeTruthy();
    await mkdir(join(projectDir, ".aify-zero"), { recursive: true });
    await writeFile(
      join(projectDir, ".aify-zero", "plugins.json"),
      JSON.stringify({ items: ["./plugins/proj-plugin"] }),
      "utf-8"
    );

    const opRecord = await pluginService.linkLocal({ path: opDir });
    const botRecord = await pluginService.linkLocal({ path: botDir });
    await installRecordRepo.update(botRecord.record.installId, {
      defaultForAllBots: false,
    });
    await pluginService.refreshRecordsUnlocked([botRecord.record.installId]);

    const project = await projectRepo.create({
      id: "proj-1",
      name: "Proj 1",
      primaryDir: projectDir,
    });
    if (!project) {
      throw new Error("expected project to be created");
    }
    const scan = await workspaceTrustService.inspectProject(project.id);
    expect(scan.currentFingerprint).toBeTruthy();
    await workspaceTrustService.approveTrust(project.id);

    const resolved = await sessionPluginResolver.resolveForSession({
      sessionId: "sess-order",
      botId: "bot-1",
      botPlugins: {
        mode: "all",
        installIds: [botRecord.record.installId],
        disabledInstallIds: [],
      },
      projectId: project.id,
      sessionKind: "main",
    });

    const strictEntry = resolved.pluginHooks.find(
      (h) => h.hookKey === "hook:strict-guard"
    );
    const botEntry = resolved.pluginHooks.find(
      (h) => h.hookKey === "hook:bot-hook"
    );
    const repoDataDir = resolved.pluginHooks.find(
      (h) => h.canonicalId === "repo/proj-plugin"
    )?.pluginDataDir;

    expect({
      order: resolved.pluginHooks.map(
        (h) => `${h.scope}:${h.canonicalId}:${h.hookKey}`
      ),
      strictMissing: strictEntry?.needsConfigBlocking?.missingKeys,
      strictMatcher: strictEntry?.needsConfigBlocking?.matcher,
      botEnv: botEntry?.handler?.env,
      hasOpData: resolved.writableDirs.includes(
        paths.getPluginDataDir(opRecord.record.installId)
      ),
      hasBotData: resolved.writableDirs.includes(
        paths.getPluginDataDir(botRecord.record.installId)
      ),
      hasRepoData:
        repoDataDir !== undefined &&
        resolved.writableDirs.includes(repoDataDir) &&
        existsSync(repoDataDir),
    }).toStrictEqual({
      order: [
        `operator:local/op-plugin:${stableHookKey("PreToolUse", { command: "node", args: ["./anon.js"] })}`,
        "operator:local/op-plugin:hook:strict-guard",
        "bot:local/bot-plugin:hook:bot-hook",
        "project:repo/proj-plugin:hook:proj-hook",
      ],
      strictMissing: ["GUARD_TOKEN"],
      strictMatcher: "shell",
      botEnv: { HOOK_MODE: "strict" },
      hasOpData: true,
      hasBotData: true,
      hasRepoData: true,
    });

    await installRecordRepo.update(opRecord.record.installId, {
      disabledComponents: ["hook:strict-guard"],
    });
    await pluginService.refreshRecordsUnlocked([opRecord.record.installId]);

    const afterDisable = await sessionPluginResolver.resolveForSession({
      sessionId: "sess-order",
      botId: "bot-1",
      botPlugins: {
        mode: "all",
        installIds: [botRecord.record.installId],
        disabledInstallIds: [],
      },
      projectId: project.id,
      sessionKind: "main",
    });
    expect({
      hasDisabledGuard: afterDisable.pluginHooks.some(
        (h) => h.hookKey === "hook:strict-guard"
      ),
      hasSibling: afterDisable.pluginHooks.some(
        (h) => h.canonicalId === "local/op-plugin"
      ),
    }).toStrictEqual({
      hasDisabledGuard: false,
      hasSibling: true,
    });

    await installRecordRepo.update(opRecord.record.installId, {
      disabledComponents: [],
    });
    await pluginService.refreshRecordsUnlocked([opRecord.record.installId]);
    await pluginConfigService.setSecretValue({
      scope: "operator",
      scopeId: "global",
      canonicalId: "local/op-plugin",
      key: "GUARD_TOKEN",
      value: "top-secret-guard-token",
    });

    const afterSecret = await sessionPluginResolver.resolveForSession({
      sessionId: "sess-order",
      botId: "bot-1",
      botPlugins: {
        mode: "all",
        installIds: [botRecord.record.installId],
        disabledInstallIds: [],
      },
      projectId: project.id,
      sessionKind: "main",
    });
    const readyGuard = afterSecret.pluginHooks.find(
      (h) => h.hookKey === "hook:strict-guard"
    );
    expect({
      needsConfigBlocking: readyGuard?.needsConfigBlocking,
      env: readyGuard?.handler?.env,
      redacted: afterSecret.redactor.redact(
        "leaked top-secret-guard-token here"
      ),
    }).toStrictEqual({
      needsConfigBlocking: undefined,
      env: { TOKEN: "top-secret-guard-token" },
      redacted: "leaked [REDACTED] here",
    });
  });

  test("deduplicates one canonicalId active at bot and project to one project-scoped hook with the merged config", async () => {
    const server = track(await createTestServer("aify-hook-dedupe-"));
    const {
      installRecordRepo,
      pluginConfigService,
      projectRepo,
      pluginService,
      sessionPluginResolver,
    } = server.runtime;
    const pluginsBase = await makeTempDir("aify-dedupe-plugins-");
    const projectDir = await makeTempDir("aify-dedupe-proj-");
    const pluginDir = await writeLocalPlugin(pluginsBase, "dedupe-hook", {
      config: { MODE: { type: "string", default: "from-default" } },
      hooks: {
        PreToolUse: [
          {
            id: "dedupe",
            command: "node",
            args: ["./dedupe.js"],
            env: { HOOK_MODE: placeholder("config.MODE") },
          },
        ],
      },
    });

    const linked = await pluginService.linkLocal({ path: pluginDir });
    const { installId } = linked.record;
    const { canonicalId } = linked.record;
    await installRecordRepo.update(installId, { defaultForAllBots: false });
    await pluginService.refreshRecordsUnlocked([installId]);

    const project = await projectRepo.create({
      id: "proj-dedupe",
      name: "Dedupe project",
      primaryDir: projectDir,
    });
    if (!project) {
      throw new Error("expected a project to be created");
    }
    await projectRepo.update(project.id, {
      plugins: { installIds: [installId], disabledInstallIds: [] },
    });

    await pluginConfigService.setConfigValue({
      scope: "bot",
      scopeId: "bot-dedupe",
      canonicalId,
      key: "MODE",
      value: "from-bot",
    });
    await pluginConfigService.setConfigValue({
      scope: "project",
      scopeId: project.id,
      canonicalId,
      key: "MODE",
      value: "from-project",
    });

    const resolved = await sessionPluginResolver.resolveForSession({
      sessionId: "sess-dedupe",
      botId: "bot-dedupe",
      botPlugins: {
        mode: "all",
        installIds: [installId],
        disabledInstallIds: [],
      },
      projectId: project.id,
      sessionKind: "main",
    });

    expect(
      resolved.pluginHooks
        .filter((hook) => hook.canonicalId === canonicalId)
        .map((hook) => ({
          hookKey: hook.hookKey,
          scope: hook.scope,
          env: hook.handler?.env,
        }))
    ).toStrictEqual([
      {
        hookKey: "hook:dedupe",
        scope: "project",
        env: { HOOK_MODE: "from-project" },
      },
    ]);
  });

  test("host-assembly mounts PluginHookExtension + writable PLUGIN_DATA, passes readonly policy, redacts secrets, and honors global kill switch live", async () => {
    const server = track(await createTestServer("aify-hook-runtime-"));
    await configureTestModel(server);
    const {
      paths,
      pluginService,
      pluginConfigService,
      settingsService,
      resolveSessionHost,
    } = server.runtime;

    const pluginsBase = await makeTempDir("aify-e2e-hook-plugin-");
    const pluginDir = await writeLocalPlugin(pluginsBase, "live-guard", {
      config: {
        API_SECRET: { type: "string", secret: true, required: true },
      },
      hooks: {
        PreToolUse: [
          {
            id: "check",
            command: process.execPath,
            args: [`${placeholder("PLUGIN_ROOT")}/hook.cjs`],
            env: { MY_SECRET: placeholder("secret.API_SECRET") },
            matcher: "shell",
          },
        ],
      },
    });
    await writeFile(
      join(pluginDir, "hook.cjs"),
      [
        'const fs = require("node:fs");',
        'const path = require("node:path");',
        'const payload = JSON.parse(fs.readFileSync(0, "utf8"));',
        'fs.writeFileSync(path.join(process.env.PLUGIN_DATA, "ran.txt"), payload.approval_policy);',
        'process.stdout.write(JSON.stringify({ decision: "deny", reason: "blocked with " + process.env.MY_SECRET }));',
      ].join("\n"),
      "utf-8"
    );

    const linked = await pluginService.linkLocal({ path: pluginDir });
    await pluginConfigService.setSecretValue({
      scope: "operator",
      scopeId: "global",
      canonicalId: "local/live-guard",
      key: "API_SECRET",
      value: "super-secret-value-12345",
    });

    const modelRef = { providerId: "test-provider", modelId: "m1" };
    const host = await resolveSessionHost({
      sessionId: "sess-live-hook",
      botId: DEFAULT_BOT_ID,
      model: modelRef,
    });

    const dataDir = paths.getPluginDataDir(linked.record.installId);
    const compactHost = await resolveSessionHost({
      sessionId: "sess-live-hook",
      botId: DEFAULT_BOT_ID,
      model: modelRef,
      purpose: "compaction",
    });
    expect({
      hasDataRoot: host.sandbox.describe().roots.includes(dataDir),
      hasMainExt: host.extensions?.some(
        (ext) => ext.id === PLUGIN_HOOK_EXTENSION_ID
      ),
      hasCompactExt: compactHost.extensions?.some(
        (ext) => ext.id === PLUGIN_HOOK_EXTENSION_ID
      ),
    }).toStrictEqual({
      hasDataRoot: true,
      hasMainExt: true,
      hasCompactExt: false,
    });

    const agent = await createSessionAgent({
      ...host,
      sessionId: "sess-live-hook",
      approvalPolicy: "readonly",
      model: { ref: modelRef },
      store: {} as unknown as AgentStore,
      session: new AgentSession({ turns: [] }),
      subagentFactory: () => ({}) as never,
    });

    const pre = await agent.hooks.emitAsyncHooks(
      "pre_tool_call",
      {
        sessionId: "sess-live-hook",
        turnId: "t1",
        stepId: "s1",
        toolCallId: "c1",
        toolName: "bash",
        input: { command: "echo test" },
        messages: [],
      },
      agent.extensionApi
    );
    expect(pre[0]).toMatchObject({
      decision: "deny",
      reason: "blocked with [REDACTED]",
    });
    expect(existsSync(join(dataDir, "ran.txt"))).toBeTruthy();

    await settingsService.updateUserSettings({ pluginHooksEnabled: false });
    const afterDisable = await agent.hooks.emitAsyncHooks(
      "pre_tool_call",
      {
        sessionId: "sess-live-hook",
        turnId: "t1",
        stepId: "s1",
        toolCallId: "c2",
        toolName: "bash",
        input: { command: "echo test" },
        messages: [],
      },
      agent.extensionApi
    );
    expect(afterDisable).toStrictEqual([]);

    await agent.dispose();
  });

  test("custom Bot (mode: selected) orders defaultForAllBots plugin at bot scope, and real TurnStore persists UserPromptSubmit modelContext across reload", async () => {
    const server = track(await createTestServer("aify-hook-scope-persist-"));
    const { pluginService, sessionPluginResolver, store } = server.runtime;

    const pluginsBase = await makeTempDir("aify-hook-custom-bot-");
    const opOnlyDir = await writeLocalPlugin(pluginsBase, "aaa-op-only", {
      hooks: {
        PreToolUse: [{ id: "op", command: "echo", args: ["op"] }],
      },
    });
    const sharedDir = await writeLocalPlugin(pluginsBase, "aaa-shared-bot", {
      hooks: {
        PreToolUse: [{ id: "bot", command: "echo", args: ["bot"] }],
      },
    });
    const opOnly = await pluginService.linkLocal({ path: opOnlyDir });
    const shared = await pluginService.linkLocal({ path: sharedDir });

    const resolved = await sessionPluginResolver.resolveForSession({
      sessionId: "sess-custom-bot",
      botId: "custom-bot",
      botPlugins: {
        mode: "selected",
        installIds: [shared.record.installId],
        disabledInstallIds: [],
      },
      sessionKind: "main",
    });
    expect(
      resolved.pluginHooks.map((h) => ({
        canonicalId: h.canonicalId,
        scope: h.scope,
      }))
    ).toStrictEqual([{ canonicalId: "local/aaa-shared-bot", scope: "bot" }]);

    const resolvedAll = await sessionPluginResolver.resolveForSession({
      sessionId: "sess-all-bot",
      botId: "all-bot",
      botPlugins: {
        mode: "all",
        installIds: [shared.record.installId],
        disabledInstallIds: [],
      },
      sessionKind: "main",
    });
    expect(
      resolvedAll.pluginHooks
        .filter(
          (h) =>
            h.canonicalId === opOnly.record.canonicalId ||
            h.canonicalId === shared.record.canonicalId
        )
        .map((h) => ({ canonicalId: h.canonicalId, scope: h.scope }))
    ).toStrictEqual([
      { canonicalId: "local/aaa-op-only", scope: "operator" },
      { canonicalId: "local/aaa-shared-bot", scope: "bot" },
    ]);

    await store.saveSession({
      id: "sess-real-turn-persist",
      title: "",
      metadata: {},
    });
    const turnId = "turn-user-persist";
    const stepId = "step-user-persist";
    const initialTurn = {
      id: turnId,
      type: "user" as const,
      createdAt: 100,
      status: "done" as const,
      content: [
        {
          id: stepId,
          type: "user" as const,
          createdAt: 100,
          status: "done" as const,
          content: [
            {
              type: "text" as const,
              text: "hello persisted",
              state: "done" as const,
              createdAt: 100,
            },
          ],
        },
      ],
    };
    await store.saveTurn(
      {
        id: turnId,
        sessionId: "sess-real-turn-persist",
        type: "user",
        metadata: {},
        content: initialTurn,
        createdAt: new Date(100),
      },
      { head: true }
    );

    const updatedTurn = {
      ...initialTurn,
      content: [
        {
          ...initialTurn.content[0]!,
          modelContext: "[plugin:@acme/ctx]\npersisted-across-reload",
        },
      ],
    };
    await store.updateTurn("sess-real-turn-persist", turnId, updatedTurn, {
      stepIds: new Set([stepId]),
    });

    const reloaded = await store.getBranchTurns("sess-real-turn-persist");
    const reloadedTurn = reloaded[0]?.content;
    expect(
      reloadedTurn?.type === "user"
        ? reloadedTurn.content[0]?.modelContext
        : null
    ).toBe("[plugin:@acme/ctx]\npersisted-across-reload");
  });
});
