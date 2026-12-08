import type {
  BotToolDetail,
  BotToolOptions,
  BotToolSummary,
  CreateBotToolInput,
  CreateBotToolMetadata,
  CreateBotToolOutput,
  GetBotInput,
  GetBotToolMetadata,
  GetBotToolOutput,
  ListBotsInput,
  ListBotsToolMetadata,
  ListBotsToolOutput,
  UpdateBotToolInput,
  UpdateBotToolMetadata,
  UpdateBotToolOutput,
} from "@workspace/agent-client";
import type { ModelRef } from "@workspace/shared/model";
import { tool } from "ai";
import type { Tool } from "ai";
import { z } from "zod";

import type { AgentContext } from "../agent-context";
import type {
  BotToolsCallContext,
  BotToolsPort,
} from "../extensions/capabilities";

export type BotToolsRuntime = {
  bots: BotToolsPort;
  /** The live Approval Policy of the session, read when a write runs. */
  approvalPolicy: () => BotToolsCallContext["approvalPolicy"];
};

/**
 * A Bot call the host refused, in the sentence the model reads.
 *
 * The host writes the sentence: it knows which reference failed and what the
 * model must call next. The tools only pass it through.
 */
export class BotToolsError extends Error {
  override name = "BotToolsError";
}

/** The refusal text, or undefined when the error is not a Bot refusal. */
function refusalText(error: unknown): string | undefined {
  return error instanceof BotToolsError ? error.message : undefined;
}

const modelRefSchema = z
  .object({
    providerId: z.string().min(1),
    modelId: z.string().min(1),
  })
  .strict();

const skillsSchema = z
  .object({
    globalMode: z.enum(["none", "all", "selected"]),
    globalNames: z.array(z.string().min(1)),
  })
  .strict();

const delegationSchema = z
  .object({
    mode: z.enum(["none", "all", "selected"]),
    botIds: z.array(z.string().min(1)),
  })
  .strict();

const compactionSchema = z
  .object({
    auto: z.boolean().optional(),
    thresholdRatio: z.number().min(0.5).max(0.95).optional(),
    reserveTokens: z.number().int().min(0).optional(),
    keepRecentTokens: z.number().int().min(0).optional(),
    pruneToolResults: z.boolean().optional(),
    maxSummaryTokens: z.number().int().min(256).optional(),
  })
  .strict();

const mcpSelectionSchema = z
  .object({
    globalMode: z.enum(["all", "selected"]).optional(),
    globalServerIds: z.array(z.string().min(1)).optional(),
  })
  .strict();

const toolGroupsSchema = z
  .object({
    files: z.boolean(),
    shell: z.boolean(),
    web: z.boolean(),
    jobs: z.boolean(),
    timers: z.boolean(),
    subagent: z.boolean(),
    bots: z.boolean(),
  })
  .partial()
  .strict();

/** The writable fields, as a patch. Omitted means unchanged. */
const botPatchShape = {
  description: z.string().nullable().optional(),
  instructions: z.string().nullable().optional(),
  defaultModel: modelRefSchema.nullable().optional(),
  defaultEffort: z
    .enum(["default", "off", "low", "medium", "high", "ultra"])
    .nullable()
    .optional(),
  defaultProjectId: z.string().min(1).nullable().optional(),
  defaultApprovalPolicy: z
    .enum(["edit", "readonly", "unrestricted"])
    .optional(),
  includeGlobalContext: z.boolean().optional(),
  toolGroups: toolGroupsSchema.optional(),
  skills: skillsSchema.optional(),
  mcp: mcpSelectionSchema.optional(),
  delegation: delegationSchema.optional(),
  compaction: compactionSchema.nullable().optional(),
} as const;

const listBotsInputSchema = z
  .object({ includeOptions: z.boolean().optional() })
  .strict();

const getBotInputSchema = z.object({ botId: z.string().min(1) }).strict();

const createBotInputSchema = z
  .object({ name: z.string().min(1).max(100), ...botPatchShape })
  .strict();

const updateBotInputSchema = z
  .object({
    botId: z.string().min(1),
    name: z.string().min(1).max(100).optional(),
    ...botPatchShape,
  })
  .strict();

/** A model as one line: absent means the Bot follows the global default. */
const renderModel = (model: ModelRef | null): string =>
  model === null ? "global default" : `${model.providerId}/${model.modelId}`;

const renderList = (items: readonly string[], empty = "none"): string =>
  items.length === 0 ? empty : items.join(", ");

const renderEnabledGroups = (groups: BotToolDetail["toolGroups"]): string =>
  renderList(
    Object.entries(groups)
      .filter(([, on]) => on)
      .map(([group]) => group)
  );

/**
 * A Bot in one line.
 *
 * A list is a choice, not a configuration dump: the model calls `get-bot` for
 * the instructions, the skill names, and the private servers.
 */
function renderSummary(bot: BotToolSummary): string {
  const description =
    bot.description === null || bot.description.trim() === ""
      ? ""
      : `: ${bot.description}`;
  const effort =
    bot.defaultEffort === null ? "" : ` (effort: ${bot.defaultEffort})`;
  const project =
    bot.defaultProjectId === null ? "" : ` project=${bot.defaultProjectId}`;

  return `- ${bot.id} — ${bot.name}${
    bot.isDefault ? " (Default Bot)" : ""
  }${description}. model=${renderModel(bot.defaultModel)}${effort} approval=${
    bot.defaultApprovalPolicy
  }${project} groups=${renderEnabledGroups(bot.toolGroups)}`;
}

/** One titled list of references: the id first, so the model can pass it back. */
function renderReferenceBlock(
  title: string,
  lines: readonly string[],
  empty: string
): string {
  return `${title}:\n${lines.length === 0 ? `- ${empty}` : lines.join("\n")}`;
}

function renderOptions(options: BotToolOptions): string {
  return [
    renderReferenceBlock(
      "Projects",
      options.projects.map((project) => `- ${project.id} — ${project.name}`),
      "none"
    ),
    renderReferenceBlock(
      "Active models",
      options.models.map(
        (model) =>
          `- ${model.providerId}/${model.modelId} — ${model.modelName} (${model.providerName})`
      ),
      "none configured"
    ),
    renderReferenceBlock(
      "Global skills",
      options.skills.map(
        (skill) =>
          `- ${skill.name}${
            skill.description.trim() === "" ? "" : `: ${skill.description}`
          }`
      ),
      "none"
    ),
    renderReferenceBlock(
      "Global MCP servers",
      options.mcpServers.map((server) => `- ${server.id} — ${server.name}`),
      "none"
    ),
  ].join("\n\n");
}

const renderListOutput = (metadata: ListBotsToolMetadata): string => {
  const lines = [
    "Bots:",
    ...(metadata.bots.length === 0
      ? ["- none"]
      : metadata.bots.map(renderSummary)),
  ];
  const options =
    metadata.options === undefined
      ? ""
      : `\n\n${renderOptions(metadata.options)}`;

  return `${lines.join("\n")}${options}`;
};

/** A full Bot, in the order a reader changes it. */
function renderDetail(bot: BotToolDetail): string {
  const servers = bot.mcp.servers.map((server) =>
    server.transport.type === "stdio"
      ? `- ${server.id} ${server.name} (stdio${
          server.enabled ? "" : ", disabled"
        }; env keys: ${renderList(server.transport.envKeys)})`
      : `- ${server.id} ${server.name} (${server.transport.type}${
          server.enabled ? "" : ", disabled"
        }; header keys: ${renderList(server.transport.headerKeys)})`
  );

  return [
    `Bot ${bot.name} (${bot.id})${bot.isDefault ? " — Default Bot" : ""}`,
    `Description: ${bot.description ?? "none"}`,
    `Instructions: ${bot.instructions ?? "none"}`,
    `Model: ${renderModel(bot.defaultModel)}${
      bot.defaultEffort === null ? "" : ` (effort: ${bot.defaultEffort})`
    }`,
    `Default project: ${bot.defaultProjectId ?? "none"}`,
    `Approval policy: ${bot.defaultApprovalPolicy}`,
    `Include global context: ${bot.includeGlobalContext ? "yes" : "no"}`,
    `Tool groups: ${renderEnabledGroups(bot.toolGroups)}`,
    `Skills: mode=${bot.skills.globalMode} names=${renderList(
      bot.skills.globalNames
    )}`,
    `Global MCP: mode=${bot.mcp.globalMode} ids=${renderList(
      bot.mcp.globalServerIds
    )}`,
    `Private MCP servers:\n${
      servers.length === 0 ? "- none" : servers.join("\n")
    }`,
    `Delegation: mode=${bot.delegation.mode} botIds=${renderList(
      bot.delegation.botIds
    )}`,
    `Compaction: ${
      bot.compaction === null
        ? "inherit global"
        : JSON.stringify(bot.compaction)
    }`,
    `Environment keys: ${renderList(bot.envKeys)}`,
    `Bot Home: ${bot.homeDir}`,
    `Bot Workspace: ${bot.workspaceDir}`,
    `Skills directory: ${bot.skillsDir}`,
  ].join("\n");
}

const LIST_DESCRIPTION = `List the Bots this server holds, the Default Bot first. A row is a summary: the id, the name, the model, the Approval Policy, and the enabled tool groups.

Call it with includeOptions: true before you create or change a Bot. The same call then returns the Projects, the active Models, the global Skills, and the global MCP Servers that a Bot field may name. It returns no credential.`;

const GET_DESCRIPTION = `Read one Bot: its instructions, model, Default Project, Approval Policy, tool groups, skills, global MCP selection, private MCP servers, Delegation policy, compaction override, Bot Home, Bot Workspace, and skills directory.

Private MCP servers show the names of their environment variables or headers, never the values. The Bot environment is the same: names only.`;

const CREATE_DESCRIPTION = `Create a custom Bot. Name is required; every other field is optional and the created Bot follows the global defaults for the fields you leave out.

The new Bot starts with Bot management off, and it takes effect on the next Run. Call list-bots with includeOptions: true first when the call names a Project, a Model, a global Skill, or a global MCP Server, so a bad reference fails before the call.`;

const UPDATE_DESCRIPTION = `Change an existing Bot, including the Default Bot and the Bot that owns this session. The change takes effect on the next Run of that Bot's sessions, not in this Run.

Send only the fields to change. A field you leave out stays as it is. Send null to clear a field that may be empty. toolGroups and compaction merge into the stored value.

You cannot write the Bot environment, the sandbox settings, the private MCP servers, the workspace path, or the avatar: the Operator sets them in the Bot settings. You cannot turn Bot management on, and you cannot set a Default Approval Policy that is looser than this session's policy.`;

/** Builds the Bot tools that one session may call. */
export function createBotTools({
  bots,
  approvalPolicy,
}: BotToolsRuntime): Record<string, Tool> {
  const listBots = tool<ListBotsInput, ListBotsToolOutput, AgentContext>({
    description: LIST_DESCRIPTION,
    inputSchema: listBotsInputSchema,
    async execute({ includeOptions }) {
      try {
        const metadata = await bots.list({
          includeOptions: includeOptions === true,
        });
        return { code: "ok", output: renderListOutput(metadata), metadata };
      } catch (error) {
        const text = refusalText(error);
        if (text === undefined) {
          throw error;
        }
        return { code: "error", output: text };
      }
    },
  });

  const getBot = tool<GetBotInput, GetBotToolOutput, AgentContext>({
    description: GET_DESCRIPTION,
    inputSchema: getBotInputSchema,
    async execute({ botId }) {
      try {
        const metadata: GetBotToolMetadata = await bots.get({ botId });
        return { code: "ok", output: renderDetail(metadata.bot), metadata };
      } catch (error) {
        const text = refusalText(error);
        if (text === undefined) {
          throw error;
        }
        return { code: "error", output: text };
      }
    },
  });

  const createBot = tool<CreateBotToolInput, CreateBotToolOutput, AgentContext>(
    {
      description: CREATE_DESCRIPTION,
      inputSchema: createBotInputSchema,
      async execute(input) {
        try {
          const metadata: CreateBotToolMetadata = await bots.create(input, {
            approvalPolicy: approvalPolicy(),
          });
          return {
            code: "ok",
            output: `Created.\n${renderDetail(metadata.bot)}`,
            metadata,
          };
        } catch (error) {
          const text = refusalText(error);
          if (text === undefined) {
            throw error;
          }
          return { code: "error", output: text };
        }
      },
    }
  );

  const updateBot = tool<UpdateBotToolInput, UpdateBotToolOutput, AgentContext>(
    {
      description: UPDATE_DESCRIPTION,
      inputSchema: updateBotInputSchema,
      async execute(input) {
        try {
          const metadata: UpdateBotToolMetadata = await bots.update(input, {
            approvalPolicy: approvalPolicy(),
          });
          return {
            code: "ok",
            output: `Updated. The change takes effect on the next Run.\n${renderDetail(
              metadata.bot
            )}`,
            metadata,
          };
        } catch (error) {
          const text = refusalText(error);
          if (text === undefined) {
            throw error;
          }
          return { code: "error", output: text };
        }
      },
    }
  );

  return {
    "list-bots": listBots,
    "get-bot": getBot,
    "create-bot": createBot,
    "update-bot": updateBot,
  };
}
