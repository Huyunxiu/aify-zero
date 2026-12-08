import { BotToolsError, strictestApprovalPolicy } from "@workspace/agent";
import type { BotToolsCallContext, BotToolsPort } from "@workspace/agent";
import type {
  ApprovalPolicy,
  BotDetail,
  BotMcpConfig,
  BotToolDetail,
  BotToolMcpServer,
  BotToolOptions,
  BotToolSummary,
  CreateBotToolInput,
  CreateBotToolMetadata,
  GetBotToolMetadata,
  ListBotsToolMetadata,
  UpdateBotToolInput,
  UpdateBotToolMetadata,
} from "@workspace/agent-client";
import {
  CUSTOM_BOT_TOOL_GROUPS,
  DEFAULT_BOT_MCP_CONFIG,
} from "@workspace/agent-client";

import { ApiError } from "../../errors";
import type { ProjectRepository } from "../project/project.repository";
import type { SettingsService } from "../settings/settings.service";
import type { CreateBotInput, UpdateBotInput } from "./bot.schema";
import type { BotService } from "./bot.service";

export interface BotToolsPortDeps {
  readonly bots: Pick<
    BotService,
    | "listBotDetails"
    | "readBot"
    | "createBot"
    | "updateBot"
    | "listGlobalSkills"
  >;
  readonly projects: Pick<ProjectRepository, "list" | "findById">;
  readonly settings: Pick<
    SettingsService,
    "getUserSettings" | "findConfiguredModel"
  >;
}

/** The instruction every invalid-reference refusal ends with. */
const OPTIONS_HINT =
  "Call list-bots({ includeOptions: true }) to read the valid values.";

const refuse = (message: string): never => {
  throw new BotToolsError(message);
};

/** One private MCP server, with the names of its secrets and no values. */
function toToolMcpServer(
  server: BotDetail["mcp"]["servers"][number]
): BotToolMcpServer {
  const base = { id: server.id, name: server.name, enabled: server.enabled };

  return server.transport.type === "stdio"
    ? {
        ...base,
        transport: {
          type: "stdio",
          command: server.transport.command,
          args: server.transport.args,
          envKeys: Object.keys(server.transport.env).toSorted(),
        },
      }
    : {
        ...base,
        transport: {
          type: server.transport.type,
          url: server.transport.url,
          headerKeys: Object.keys(server.transport.headers).toSorted(),
        },
      };
}

/** A Bot without its secrets: the shape every Bot tool answers with. */
function toToolDetail(bot: BotDetail): BotToolDetail {
  return {
    id: bot.id,
    isDefault: bot.isDefault,
    name: bot.name,
    description: bot.description,
    defaultModel: bot.defaultModel,
    defaultEffort: bot.defaultEffort,
    defaultProjectId: bot.defaultProjectId,
    defaultApprovalPolicy: bot.defaultApprovalPolicy,
    toolGroups: bot.toolGroups,
    instructions: bot.instructions,
    includeGlobalContext: bot.includeGlobalContext,
    skills: bot.skills,
    mcp: {
      globalMode: bot.mcp.globalMode,
      globalServerIds: bot.mcp.globalServerIds,
      servers: bot.mcp.servers.map(toToolMcpServer),
    },
    delegation: bot.delegation,
    compaction: bot.compaction,
    sandbox: bot.sandbox,
    envKeys: bot.envKeys,
    homeDir: bot.homeDir,
    workspaceDir: bot.workspaceDir,
    skillsDir: bot.skillsDir,
  };
}

function toToolSummary(bot: BotDetail): BotToolSummary {
  return {
    id: bot.id,
    isDefault: bot.isDefault,
    name: bot.name,
    description: bot.description,
    defaultModel: bot.defaultModel,
    defaultEffort: bot.defaultEffort,
    defaultProjectId: bot.defaultProjectId,
    defaultApprovalPolicy: bot.defaultApprovalPolicy,
    toolGroups: bot.toolGroups,
  };
}

/**
 * The Bot management port: the one server seam that decides what a Bot tool
 * may change.
 *
 * It checks every reference before a write, keeps the read-only fields out of
 * every patch, clamps the Default Approval Policy to the session's policy, and
 * blocks the two ways a session could grant itself Bot management. The four
 * tools in `packages/agent` never touch the Bot store.
 */
export function createBotToolsPort(deps: BotToolsPortDeps): BotToolsPort {
  const assertProject = async (
    projectId: string | null | undefined
  ): Promise<void> => {
    if (typeof projectId !== "string" || projectId.length === 0) {
      return;
    }
    if ((await deps.projects.findById(projectId)) === null) {
      refuse(`No Project has id "${projectId}". ${OPTIONS_HINT}`);
    }
  };

  const assertModel = async (
    model: NonNullable<CreateBotToolInput["defaultModel"]>
  ): Promise<void> => {
    if ((await deps.settings.findConfiguredModel(model)) === undefined) {
      refuse(
        `No active Model "${model.providerId}/${model.modelId}". ${OPTIONS_HINT}`
      );
    }
  };

  const assertGlobalSkills = async (
    names: readonly string[]
  ): Promise<void> => {
    if (names.length === 0) {
      return;
    }
    const globalSkills = await deps.bots.listGlobalSkills();
    const known = new Set(globalSkills.map((skill) => skill.name));
    const missing = names.filter((name) => !known.has(name));

    if (missing.length > 0) {
      refuse(
        `No global Skill named ${missing
          .map((name) => `"${name}"`)
          .join(", ")}. ${OPTIONS_HINT}`
      );
    }
  };

  const assertGlobalMcpServers = async (
    ids: readonly string[]
  ): Promise<void> => {
    if (ids.length === 0) {
      return;
    }
    const settings = await deps.settings.getUserSettings();
    const known = new Set(settings.mcpServers.map((server) => server.id));
    const missing = ids.filter((id) => !known.has(id));

    if (missing.length > 0) {
      refuse(
        `No global MCP Server has id ${missing
          .map((id) => `"${id}"`)
          .join(", ")}. ${OPTIONS_HINT}`
      );
    }
  };

  /**
   * The Delegation targets a Bot may name.
   *
   * It is the same set the Bot settings screen offers: every active Bot but the
   * one being changed, so a Bot never delegates to itself.
   */
  const assertDelegationTargets = async (
    ids: readonly string[],
    targetBotId: string | null
  ): Promise<void> => {
    if (ids.length === 0) {
      return;
    }
    const active = await deps.bots.listBotDetails();
    const allowed = new Set(
      active.filter((bot) => bot.id !== targetBotId).map((bot) => bot.id)
    );
    const invalid = ids.filter((id) => !allowed.has(id));

    if (invalid.length > 0) {
      const self =
        targetBotId !== null && invalid.includes(targetBotId)
          ? " A Bot never delegates to itself."
          : "";
      refuse(
        `No other active Bot has id ${invalid
          .map((id) => `"${id}"`)
          .join(", ")}.${self} ${OPTIONS_HINT}`
      );
    }
  };

  const assertApprovalPolicy = (
    requested: ApprovalPolicy,
    sessionPolicy: ApprovalPolicy
  ): void => {
    if (strictestApprovalPolicy(sessionPolicy, requested) !== requested) {
      refuse(
        `The requested Default Approval Policy "${requested}" is looser than this session's policy "${sessionPolicy}". A session cannot grant a Bot more authority than it holds.`
      );
    }
  };

  const validatePatch = async (
    patch: CreateBotToolInput | UpdateBotToolInput,
    context: BotToolsCallContext,
    targetBotId: string | null
  ): Promise<void> => {
    if (patch.defaultApprovalPolicy !== undefined) {
      assertApprovalPolicy(patch.defaultApprovalPolicy, context.approvalPolicy);
    }
    await assertProject(patch.defaultProjectId);
    if (patch.defaultModel !== null && patch.defaultModel !== undefined) {
      await assertModel(patch.defaultModel);
    }
    if (patch.skills !== undefined) {
      await assertGlobalSkills(patch.skills.globalNames);
    }
    if (patch.mcp?.globalServerIds !== undefined) {
      await assertGlobalMcpServers(patch.mcp.globalServerIds);
    }
    if (patch.delegation !== undefined) {
      await assertDelegationTargets(patch.delegation.botIds, targetBotId);
    }
  };

  const options = async (): Promise<BotToolOptions> => {
    const [settings, projects, skills] = await Promise.all([
      deps.settings.getUserSettings(),
      deps.projects.list(),
      deps.bots.listGlobalSkills(),
    ]);

    return {
      projects: projects.map((project) => ({
        id: project.id,
        name: project.name,
      })),
      models: settings.providers
        .filter((provider) => provider.active)
        .flatMap((provider) =>
          provider.models
            .filter((model) => model.active)
            .map((model) => ({
              providerId: provider.id,
              providerName: provider.name,
              modelId: model.id,
              modelName: model.name,
            }))
        ),
      skills: skills.map((skill) => ({
        name: skill.name,
        description: skill.description,
      })),
      mcpServers: settings.mcpServers.map((server) => ({
        id: server.id,
        name: server.name,
      })),
    };
  };

  const list = async ({
    includeOptions,
  }: {
    includeOptions: boolean;
  }): Promise<ListBotsToolMetadata> => {
    const bots = await deps.bots.listBotDetails();

    return {
      bots: bots.map(toToolSummary),
      ...(includeOptions ? { options: await options() } : {}),
    };
  };

  const get = async ({
    botId,
  }: {
    botId: string;
  }): Promise<GetBotToolMetadata> => ({
    bot: toToolDetail(await currentBot(botId)),
  });

  const create = async (
    request: CreateBotToolInput,
    context: BotToolsCallContext
  ): Promise<CreateBotToolMetadata> => {
    await validatePatch(request, context, null);

    const groups = {
      ...CUSTOM_BOT_TOOL_GROUPS,
      ...request.toolGroups,
      // Bot management is the Operator's authority: a tool call never grants it.
      bots: false,
    };
    const mcp: BotMcpConfig = {
      globalMode: request.mcp?.globalMode ?? DEFAULT_BOT_MCP_CONFIG.globalMode,
      globalServerIds: [...(request.mcp?.globalServerIds ?? [])],
      servers: [],
    };

    const input: CreateBotInput = {
      name: request.name,
      ...(request.description === undefined
        ? {}
        : { description: request.description ?? undefined }),
      ...(request.instructions === undefined
        ? {}
        : { instructions: request.instructions ?? undefined }),
      ...(request.defaultModel === undefined
        ? {}
        : { defaultModel: request.defaultModel }),
      ...(request.defaultEffort === undefined
        ? {}
        : { defaultEffort: request.defaultEffort }),
      ...(request.defaultProjectId === undefined
        ? {}
        : { defaultProjectId: request.defaultProjectId }),
      ...(request.defaultApprovalPolicy === undefined
        ? {}
        : { defaultApprovalPolicy: request.defaultApprovalPolicy }),
      ...(request.includeGlobalContext === undefined
        ? {}
        : { includeGlobalContext: request.includeGlobalContext }),
      ...(request.skills === undefined ? {} : { skills: request.skills }),
      ...(request.delegation === undefined
        ? {}
        : { delegation: request.delegation }),
      ...(request.compaction === undefined
        ? {}
        : { compaction: request.compaction }),
      mcp,
      toolGroups: groups,
    };

    try {
      return { bot: toToolDetail(await deps.bots.createBot(input)) };
    } catch (error) {
      refuseFor(error, null);
    }
  };

  const update = async (
    request: UpdateBotToolInput,
    context: BotToolsCallContext
  ): Promise<UpdateBotToolMetadata> => {
    const current = await currentBot(request.botId);
    await validatePatch(request, context, current.id);

    if (request.toolGroups?.bots === true && !current.toolGroups.bots) {
      refuse(
        "Bot management can only be turned on in the Bot settings screen, by the Operator. A session cannot grant it to a Bot."
      );
    }

    const nextBots = request.toolGroups?.bots ?? current.toolGroups.bots;
    const toolGroups = {
      ...current.toolGroups,
      ...request.toolGroups,
      bots: nextBots,
    };

    const input: UpdateBotInput = {
      botId: request.botId,
      ...(request.name === undefined ? {} : { name: request.name }),
      ...(request.description === undefined
        ? {}
        : { description: request.description }),
      ...(request.instructions === undefined
        ? {}
        : { instructions: request.instructions }),
      ...(request.defaultModel === undefined
        ? {}
        : { defaultModel: request.defaultModel }),
      ...(request.defaultEffort === undefined
        ? {}
        : { defaultEffort: request.defaultEffort }),
      ...(request.defaultProjectId === undefined
        ? {}
        : { defaultProjectId: request.defaultProjectId }),
      ...(request.defaultApprovalPolicy === undefined
        ? {}
        : { defaultApprovalPolicy: request.defaultApprovalPolicy }),
      ...(request.includeGlobalContext === undefined
        ? {}
        : { includeGlobalContext: request.includeGlobalContext }),
      ...(request.skills === undefined ? {} : { skills: request.skills }),
      ...(request.delegation === undefined
        ? {}
        : { delegation: request.delegation }),
      ...(request.compaction === undefined
        ? {}
        : {
            compaction:
              request.compaction === null
                ? null
                : { ...current.compaction, ...request.compaction },
          }),
      ...(request.mcp === undefined
        ? {}
        : {
            // The private servers stay as they are: only the global selection moves.
            mcp: {
              globalMode: request.mcp.globalMode ?? current.mcp.globalMode,
              globalServerIds:
                request.mcp.globalServerIds === undefined
                  ? [...current.mcp.globalServerIds]
                  : [...request.mcp.globalServerIds],
              servers: current.mcp.servers,
            },
          }),
      toolGroups,
    };

    try {
      return { bot: toToolDetail(await deps.bots.updateBot(input)) };
    } catch (error) {
      refuseFor(error, request.botId);
    }
  };

  /**
   * The stored Bot, in the tool's safe view, or a refusal the model can act on.
   *
   * It reads without creating directories: a `readonly` session may inspect a
   * Bot, and an inspection must not write to disk.
   */
  const currentBot = async (botId: string): Promise<BotDetail> => {
    try {
      return await deps.bots.readBot(botId);
    } catch (error) {
      refuseFor(error, botId);
    }
  };

  return { list, get, create, update };
}

/**
 * Turn a store refusal into a sentence the model can act on.
 *
 * It always throws: a refusal is a failed call, and the tool reports the text as
 * its result.
 */
function refuseFor(error: unknown, botId: string | null): never {
  if (error instanceof ApiError && error.code === "BOT_NOT_FOUND") {
    refuse(`No active Bot has id "${botId ?? ""}". ${OPTIONS_HINT}`);
  }
  if (error instanceof ApiError) {
    refuse(error.message);
  }
  throw error;
}
