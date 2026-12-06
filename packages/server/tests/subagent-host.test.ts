import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { McpManager } from "@workspace/agent";
import { DEFAULT_BOT_TOOL_GROUPS } from "@workspace/agent-client";
import type { BotModel } from "@workspace/db";
import { describe, expect, test, vi } from "vitest";

import { normalizeBotRow } from "../src/routers/bot/bot.service";
import type {
  ConfiguredModel,
  UserSettings,
} from "../src/routers/settings/settings.schema";
import { USER_SETTINGS_DEFAULTS } from "../src/routers/settings/settings.schema";
import type { SessionDirectoryResolution } from "../src/session/directories";
import {
  clampSandbox,
  createSubagentHostResolver,
} from "../src/session/subagent-host";

/** A Bot sandbox choice with the defaults this test does not care about. */
const sandbox = (
  adapter: "inherit" | "host" | "isolated" | "apple-container",
  options: { image?: string; isolateHome?: boolean } = {}
) => ({
  adapter,
  isolateHome: options.isolateHome ?? false,
  ...(options.image === undefined ? {} : { image: options.image }),
});

describe(clampSandbox, () => {
  test("keeps the target Bot's level when the parent is weaker", () => {
    expect(
      clampSandbox(sandbox("host"), sandbox("isolated"), {})
    ).toStrictEqual(sandbox("isolated"));
  });

  test("takes the parent's level when the target Bot is weaker", () => {
    expect(
      clampSandbox(sandbox("isolated"), sandbox("host"), {})
    ).toStrictEqual(sandbox("isolated"));
  });

  test("resolves inherit before comparing", () => {
    expect(
      clampSandbox(sandbox("inherit"), sandbox("host"), {
        AIFY_SANDBOX_ADAPTER: "isolated",
      })
    ).toStrictEqual(sandbox("isolated"));
  });

  test("keeps the target Bot's image and isolated home", () => {
    expect(
      clampSandbox(
        sandbox("host"),
        sandbox("apple-container", { image: "alpine", isolateHome: true }),
        {}
      )
    ).toStrictEqual({
      adapter: "apple-container",
      image: "alpine",
      isolateHome: true,
    });
  });
});

const MODEL_REF = { providerId: "test-provider", modelId: "test-model" };

/** A stored Bot row with the fields this test does not set. */
const botRow = (overrides: Partial<BotModel> & { id: string }): BotModel => ({
  name: overrides.id,
  avatarPath: null,
  description: null,
  instructions: null,
  defaultModel: null,
  defaultEffort: null,
  defaultProjectId: null,
  workspaceDir: null,
  defaultApprovalPolicy: "edit",
  toolGroups: { ...DEFAULT_BOT_TOOL_GROUPS },
  sandbox: sandbox("inherit"),
  env: {},
  skills: { globalMode: "none", globalNames: [] },
  mcp: { globalMode: "selected", globalServerIds: [], servers: [] },
  delegation: { mode: "none", botIds: [] },
  includeGlobalContext: false,
  compaction: null,
  deletedAt: null,
  createdAt: new Date(1),
  updatedAt: new Date(1),
  ...overrides,
});

/** The Bot and Project directories the resolver would read for one run. */
function directoryOf(
  botId: string,
  projectId: string | undefined
): SessionDirectoryResolution {
  const bot = normalizeBotRow(botRow({ id: botId }));
  const workspace = `/bots/${botId}/workspace`;
  return {
    bot,
    botHomeDir: `/bots/${botId}`,
    botWorkspaceDir: workspace,
    botSkillsDir: `/bots/${botId}/skills`,
    primaryDir: projectId === undefined ? workspace : "/project",
    projectDirs:
      projectId === undefined ? [workspace] : ["/project", workspace],
    hasProject: projectId !== undefined,
  };
}

/**
 * Run the real resolver over stubbed dependencies.
 *
 * The clamp and the model choice are what this test proves, so the resolver
 * itself is real and only the outside world is a stub.
 */
async function resolveFor(input: {
  parent: Partial<BotModel>;
  target: Partial<BotModel>;
}) {
  const rows = new Map<string, BotModel>([
    ["parent-bot", botRow({ id: "parent-bot", ...input.parent })],
    [
      "target-bot",
      botRow({
        id: "target-bot",
        instructions: "Target rules",
        ...input.target,
      }),
    ],
  ]);
  const dirs = path.join(mkdtempSync(path.join(tmpdir(), "subagent-host-")));

  const settings: UserSettings = {
    ...USER_SETTINGS_DEFAULTS,
    providers: [
      {
        id: MODEL_REF.providerId,
        name: "Test",
        protocol: "openai-chat",
        baseURL: "http://127.0.0.1:1",
        apiKey: "test",
        active: true,
        models: [{ id: MODEL_REF.modelId, name: "Test", active: true }],
      },
    ],
  };

  const acquire = vi.fn<
    (request: { sessionId: string; sandbox?: unknown }) => Promise<never>
  >((request) => Promise.resolve({ ...request } as never));

  const resolve = createSubagentHostResolver({
    bots: {
      findById: (id: string) => Promise.resolve(rows.get(id) ?? null),
      insert: () => Promise.reject(new Error("not used")),
    } as never,
    settings: {
      findConfiguredModel: (ref) =>
        Promise.resolve({
          ref,
          provider: settings.providers[0]!,
          model: settings.providers[0]!.models[0]!,
        } satisfies ConfiguredModel),
      getUserSettings: () => Promise.resolve(settings),
    },
    resolveDirectories: (request) =>
      Promise.resolve(
        directoryOf(request.botId ?? "target-bot", request.projectId)
      ),
    sandboxes: { acquire },
    mcpManager: {} as unknown as McpManager,
    paths: {
      getSessionDir: (id) => path.join(dirs, "sessions", id),
      getBotWorkspaceDir: (id) => `/bots/${id}/workspace`,
    },
    env: {},
  });

  const resolution = await resolve({
    childSessionId: "child-1",
    botId: "target-bot",
    fallbackModel: MODEL_REF,
    parentBotId: "parent-bot",
    projectId: "project-1",
    parentApprovalPolicy: input.parent.defaultApprovalPolicy ?? "edit",
  });

  return { acquire, resolution };
}

describe("the Delegated Bot host", () => {
  test("takes the stricter policy and the stricter sandbox from the two Bots", async () => {
    const { acquire, resolution } = await resolveFor({
      parent: {
        defaultApprovalPolicy: "edit",
        sandbox: sandbox("isolated"),
      },
      target: {
        defaultApprovalPolicy: "readonly",
        sandbox: sandbox("host"),
      },
    });

    expect(resolution.approvalPolicy).toBe("readonly");
    expect(acquire.mock.calls[0]?.[0]).toMatchObject({
      sessionId: "child-1",
      sandbox: sandbox("isolated"),
    });
  });

  test("cannot loosen a read-only parent", async () => {
    const { resolution } = await resolveFor({
      parent: { defaultApprovalPolicy: "readonly" },
      target: { defaultApprovalPolicy: "unrestricted" },
    });

    expect(resolution.approvalPolicy).toBe("readonly");
  });

  test("mounts the parent Project with the target Bot Workspace", async () => {
    const { resolution } = await resolveFor({ parent: {}, target: {} });

    expect(resolution.host.projectDirs).toStrictEqual([
      "/project",
      "/bots/target-bot/workspace",
    ]);
  });

  test("runs the target Bot's own instructions under the parent's owning Bot", async () => {
    const { resolution } = await resolveFor({ parent: {}, target: {} });

    expect(resolution.host.botInstructions).toBe("Target rules");
    expect(resolution.host.botId).toBe("parent-bot");
    expect(resolution.botName).toBe("target-bot");
  });
});
