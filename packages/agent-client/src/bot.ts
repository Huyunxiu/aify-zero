import { MODEL_EFFORT_LABELS } from "@workspace/shared/constants";
import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";
import { z } from "zod";

import type { AllowRule } from "./allow-rule";
import { APPROVAL_POLICIES } from "./approval-policy";
import type { ApprovalPolicy } from "./approval-policy";
import { botIsolationTierSchema } from "./computer";
import type { BotIsolationTier } from "./computer";
import { mcpServerSchema } from "./mcp-config";
import type { McpServerConfig } from "./mcp-config";
import type { BotRunGuardOverride } from "./run-guard";

/** Built-in Default Bot identifier. Cannot be deleted. */
export const DEFAULT_BOT_ID = "default";

/** Display name the built-in Default Bot starts with. The name stays editable. */
export const DEFAULT_BOT_NAME = "Aify";

/** Built-in tool capability groups that a Bot can toggle independently. */
export const BOT_TOOL_GROUPS = [
  "files",
  "shell",
  "web",
  "jobs",
  "timers",
  "subagent",
  "bots",
  "automations",
] as const;

export type BotToolGroup = (typeof BOT_TOOL_GROUPS)[number];

export type BotToolGroups = Record<BotToolGroup, boolean>;

/** Every group on, Bot management off: a new custom Bot changes nothing outside itself. */
export const CUSTOM_BOT_TOOL_GROUPS: BotToolGroups = {
  files: true,
  shell: true,
  web: true,
  jobs: true,
  timers: true,
  subagent: true,
  bots: false,
  automations: true,
};

/**
 * The groups the built-in Default Bot starts with.
 *
 * Bot management belongs to the Operator. The Default Bot is the one a person
 * can talk to before they configure anything, so it starts able to manage Bots;
 * every other Bot needs the Operator to enable the group.
 */
export const DEFAULT_BOT_TOOL_GROUPS: BotToolGroups = {
  ...CUSTOM_BOT_TOOL_GROUPS,
  bots: true,
};

/** The object schema of a Bot's Tool groups; the type above is its canonical shape. */
const botToolGroupsObject = z
  .object({
    files: z.boolean(),
    shell: z.boolean(),
    web: z.boolean(),
    jobs: z.boolean(),
    timers: z.boolean(),
    subagent: z.boolean(),
    bots: z.boolean(),
    automations: z.boolean(),
  })
  .strict();

/** A stored or resolved Tool group set: all seven groups are present. */
export const botToolGroupsSchema: z.ZodType<BotToolGroups> =
  botToolGroupsObject;

/**
 * A Tool group patch: every group is optional, and an omitted group is unchanged.
 *
 * The Bot management tools send a patch, so a call can change one group without
 * naming the other seven.
 */
export const botToolGroupsPatchSchema = botToolGroupsObject.partial();

/**
 * The Tool group input of the HTTP Bot API.
 *
 * The six original groups stay required, so a caller cannot half-describe the
 * set. `bots` and `automations` are optional, so a caller written before them
 * stays valid.
 */
export const botToolGroupsInputSchema = botToolGroupsObject.extend({
  bots: z.boolean().optional(),
  automations: z.boolean().optional(),
  // Accept legacy stored Bot rows that carried the removed kernel artifacts flag.
  artifacts: z.boolean().optional(),
});

/**
 * Two-axis execution config stored on a Bot (ADR-0098).
 *
 * `defaultComputerId` is used only for project-less runs; `null` falls back to
 * the built-in Local Computer. `isolationTier` is OS-agnostic; `"inherit"`
 * follows the target Computer's default Isolation Tier (or server env override).
 */
export type BotSandboxConfig = {
  defaultComputerId: string | null;
  isolationTier: BotIsolationTier;
  image?: string;
  isolateHome: boolean;
};

export const DEFAULT_BOT_SANDBOX_CONFIG: BotSandboxConfig = {
  defaultComputerId: null,
  isolationTier: "inherit",
  isolateHome: false,
};

export const botSandboxConfigSchema = z
  .object({
    defaultComputerId: z.string().trim().min(1).nullable().default(null),
    isolationTier: botIsolationTierSchema,
    image: z.string().trim().min(1).optional(),
    isolateHome: z.boolean(),
  })
  .strict();

/** How a Bot inherits host global skills (`~/.aify-studio`, `~/.agents`). */
export const BOT_GLOBAL_SKILLS_MODES = ["none", "all", "selected"] as const;

export type BotGlobalSkillsMode = (typeof BOT_GLOBAL_SKILLS_MODES)[number];

export type BotSkillsConfig = {
  globalMode: BotGlobalSkillsMode;
  globalNames: string[];
};

export const DEFAULT_BOT_SKILLS_CONFIG: BotSkillsConfig = {
  globalMode: "none",
  globalNames: [],
};

export const botSkillsConfigSchema = z
  .object({
    globalMode: z.enum(BOT_GLOBAL_SKILLS_MODES),
    globalNames: z.array(z.string().min(1)),
  })
  .strict();

/** How a Bot chooses the custom Bots its sessions may start as Subagents. */
export const BOT_DELEGATION_MODES = ["none", "all", "selected"] as const;

export type BotDelegationMode = (typeof BOT_DELEGATION_MODES)[number];

/** The Bot Delegation policy of one Bot; a Bot never delegates to itself. */
export type BotDelegationConfig = {
  mode: BotDelegationMode;
  /** The Bots that `selected` allows; empty for the other two modes. */
  botIds: string[];
};

/** A new or upgraded Bot delegates to nothing until a person says otherwise. */
export const DEFAULT_BOT_DELEGATION_CONFIG: BotDelegationConfig = {
  mode: "none",
  botIds: [],
};

export const botDelegationConfigSchema = z
  .object({
    mode: z.enum(BOT_DELEGATION_MODES),
    botIds: z.array(z.string().min(1)),
  })
  .strict();

/** How a Bot inherits global MCP servers from `user.settings`. */
export const BOT_GLOBAL_MCP_MODES = ["all", "selected"] as const;

export type BotGlobalMcpMode = (typeof BOT_GLOBAL_MCP_MODES)[number];

export type BotMcpConfig = {
  globalMode: BotGlobalMcpMode;
  globalServerIds: string[];
  servers: McpServerConfig[];
};

export const DEFAULT_BOT_MCP_CONFIG: BotMcpConfig = {
  globalMode: "selected",
  globalServerIds: [],
  servers: [],
};

export const botMcpConfigSchema = z
  .object({
    globalMode: z.enum(BOT_GLOBAL_MCP_MODES),
    globalServerIds: z.array(z.string().min(1)),
    servers: z.array(mcpServerSchema),
  })
  .strict();

/** How a Bot activates installed Plugins and standalone Registry Items (ADR 0089). */
export const BOT_PLUGIN_MODES = ["all", "selected"] as const;

export type BotPluginMode = (typeof BOT_PLUGIN_MODES)[number];

/** Single source of truth for Plugin activation on a Bot. */
export type BotPluginsConfig = {
  mode: BotPluginMode;
  installIds: string[];
  disabledInstallIds: string[];
};

/** Custom Bots start isolated with no Plugins activated until assigned. */
export const CUSTOM_BOT_PLUGINS_CONFIG: BotPluginsConfig = {
  mode: "selected",
  installIds: [],
  disabledInstallIds: [],
};

/** The Default Bot follows global installs (`defaultForAllBots: true`) and can disable individually. */
export const DEFAULT_BOT_PLUGINS_CONFIG: BotPluginsConfig = {
  mode: "all",
  installIds: [],
  disabledInstallIds: [],
};

export const botPluginsConfigSchema = z
  .object({
    mode: z.enum(BOT_PLUGIN_MODES),
    installIds: z.array(z.string().min(1)),
    disabledInstallIds: z.array(z.string().min(1)),
  })
  .strict();

export const botCompactionOverrideSchema = z
  .object({
    auto: z.boolean().optional(),
    thresholdRatio: z.number().min(0.5).max(0.95).optional(),
    reserveTokens: z.number().int().min(0).optional(),
    keepRecentTokens: z.number().int().min(0).optional(),
    pruneToolResults: z.boolean().optional(),
    maxSummaryTokens: z.number().int().min(256).optional(),
  })
  .strict();

export type BotCompactionOverride = z.infer<typeof botCompactionOverrideSchema>;

/** Authoritative default values used when compaction overrides are customized. */
export const DEFAULT_BOT_COMPACTION_OVERRIDE: Required<BotCompactionOverride> =
  {
    auto: true,
    thresholdRatio: 0.8,
    reserveTokens: 16_384,
    keepRecentTokens: 20_000,
    pruneToolResults: true,
    maxSummaryTokens: 8192,
  };

export const botModelRefSchema = z
  .object({
    providerId: z.string().min(1),
    modelId: z.string().min(1),
  })
  .strict();

export const botEffortSchema: z.ZodType<ModelEffort> = z.enum(
  MODEL_EFFORT_LABELS as [ModelEffort, ...ModelEffort[]]
);

/**
 * The writable part of a Bot, as the Bot management tools send it.
 *
 * The runtime and secret fields are absent on purpose: the Operator sets them in
 * the Bot settings, and a tool call cannot name them. A nullable field accepts
 * `null` to clear it.
 */
export const botToolPatchSchema = z
  .object({
    description: z.string().nullable().optional(),
    instructions: z.string().nullable().optional(),
    defaultModel: botModelRefSchema.nullable().optional(),
    defaultEffort: botEffortSchema.nullable().optional(),
    defaultApprovalPolicy: z.enum(APPROVAL_POLICIES).optional(),
    includeGlobalContext: z.boolean().optional(),
    toolGroups: botToolGroupsPatchSchema.optional(),
    skills: botSkillsConfigSchema.optional(),
    mcp: z
      .object({
        globalMode: z.enum(BOT_GLOBAL_MCP_MODES).optional(),
        globalServerIds: z.array(z.string().min(1)).optional(),
      })
      .strict()
      .optional(),
    delegation: botDelegationConfigSchema.optional(),
    compaction: botCompactionOverrideSchema.nullable().optional(),
  })
  .strict();

export type BotToolPatch = z.infer<typeof botToolPatchSchema>;

/**
 * Shared Bot configuration fields persisted in SQLite (`bot` table).
 * Plaintext `env` values never leave the server; clients receive `envKeys` instead.
 */
export type BotConfig = {
  id: string;
  name: string;
  avatarPath: string | null;
  description: string | null;
  instructions: string | null;
  defaultModel: ModelRef | null;
  defaultEffort: ModelEffort | null;
  defaultApprovalPolicy: ApprovalPolicy;
  allowRules: AllowRule[];
  toolGroups: BotToolGroups;
  sandbox: BotSandboxConfig;
  skills: BotSkillsConfig;
  mcp: BotMcpConfig;
  plugins: BotPluginsConfig;
  delegation: BotDelegationConfig;
  includeGlobalContext: boolean;
  compaction: BotCompactionOverride | null;
  runGuard: BotRunGuardOverride | null;
};

/** Compact Bot representation returned in list endpoints and sidebar views. */
export type BotSummary = {
  id: string;
  isDefault: boolean;
  name: string;
  avatarPath: string | null;
  description: string | null;
  defaultModel: ModelRef | null;
  defaultEffort: ModelEffort | null;
  defaultComputerId: string | null;
  defaultApprovalPolicy: ApprovalPolicy;
  createdAt: number;
  updatedAt: number;
};

/** Full Bot detail returned to the configuration view and session assembly consumers. */
export type BotDetail = BotConfig &
  BotSummary & {
    envKeys: string[];
    homeDir: string;
    workspaceDir: string;
    skillsDir: string;
  };
