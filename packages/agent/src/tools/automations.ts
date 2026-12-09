import {
  AUTOMATION_NAME_MAX_LENGTH,
  AUTOMATION_OUTPUT_MODES,
  AUTOMATION_PROMPT_MAX_LENGTH,
  APPROVAL_POLICIES,
} from "@workspace/agent-client";
import type { ApprovalPolicy } from "@workspace/agent-client";
import { tool } from "ai";
import { z } from "zod";

import type { AgentContext } from "../agent-context";
import {
  recurrenceDraftSchema,
  renderRecurrence,
} from "../automations/recurrence";
import type {
  AutomationCreateRequest,
  AutomationToolSummary,
  AutomationToolsPort,
  AutomationUpdateRequest,
  ToolEnvironment,
} from "../extensions/capabilities";
import { formatAge } from "../timers/notice";
import type { ToolOutput } from "./types";

const AUTOMATION_CREATE_DESCRIPTION = `
Create an Automation: a task that runs again and again on a cadence, without you watching it.

- \`prompt\` is the whole instruction of every run. Write it for a fresh session that did not see this chat.
- \`daily\` and \`weekly\` take a local time and an IANA time zone. Omit the time zone to use the user's own.
- \`weekly\` takes ISO weekdays; \`[1,2,3,4,5]\` is every weekday.
- \`interval\` repeats on an absolute cadence, at least 300 seconds.
- \`outputMode\` is "merged" (one continuing session, the default) or "isolated" (a new session per run).
- An omitted \`projectId\`, \`model\`, \`modelEffort\`, or \`approvalPolicy\` follows the current Bot.
- The Automation belongs to this Bot, not to this chat. Deleting this chat keeps it.
- It fires on time and up to one minute late. After downtime, missed runs collapse into one.
`;

const AUTOMATION_LIST_DESCRIPTION = `
List this Bot's Automations.

- Every row shows its id, name, rule, state, and next firing.
- Use it before \`automation-update\` or \`automation-delete\` when you do not know the id.
`;

const AUTOMATION_UPDATE_DESCRIPTION = `
Change one Automation of this Bot.

- Send only the fields to change. An absent field keeps its value.
- \`name: null\` goes back to the name derived from the prompt.
- Changing \`recurrence\` moves the next firing to the first time the new rule allows.
- Setting \`enabled: true\` on a paused Automation skips the runs it missed and plans the next future one.
- A change that names another Bot is refused: an Automation belongs to the Bot that owns this chat.
`;

const AUTOMATION_DELETE_DESCRIPTION = `
Delete one Automation of this Bot.

- It deletes every run session of that Automation. The chat it was created from stays.
`;

/** The public shape of one Automation, shared by all four tools' metadata. */
type AutomationMetadata = { automation: AutomationToolSummary };
type AutomationListMetadata = { count: number };
type AutomationDeleteMetadata = { deleted: boolean };

const requireAutomations = (
  environment: ToolEnvironment
): AutomationToolsPort => {
  const { automations } = environment;

  if (automations === undefined) {
    throw new Error(
      "automation tools require the Automation port on the agent context (agentContext.automations)"
    );
  }

  return automations;
};

/** The Bot and the chat that scope one call. */
const callContext = (environment: ToolEnvironment) => {
  const { botId, sessionId } = environment;

  if (botId === undefined) {
    throw new Error(
      "automation tools require the owning Bot on the agent context"
    );
  }

  return { botId, sessionId };
};

const modelRefSchema = z
  .object({
    providerId: z.string().min(1),
    modelId: z.string().min(1),
  })
  .strict();

const AUTOMATION_CREATE_INPUT = z.object({
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(AUTOMATION_PROMPT_MAX_LENGTH)
    .describe(
      "The instruction of every run. A run starts in a clean session, so it cannot read this chat."
    ),
  name: z
    .string()
    .trim()
    .min(1)
    .max(AUTOMATION_NAME_MAX_LENGTH)
    .optional()
    .describe("A short name. Omit it to derive one from the prompt."),
  projectId: z
    .string()
    .min(1)
    .optional()
    .describe("The Project of the runs. Omit it to use the Bot default."),
  model: modelRefSchema
    .optional()
    .describe("The model of the runs. Omit it to use the Bot default."),
  modelEffort: z
    .string()
    .min(1)
    .optional()
    .describe("The reasoning effort of the runs."),
  approvalPolicy: z
    .enum(APPROVAL_POLICIES)
    .optional()
    .describe("How a run asks for approval. Omit it to use the Bot default."),
  outputMode: z
    .enum(AUTOMATION_OUTPUT_MODES)
    .optional()
    .describe(
      'How the runs share a session: "merged" reuses one, "isolated" starts a clean one per run.'
    ),
  recurrence: recurrenceDraftSchema.describe("When to run."),
});

const AUTOMATION_LIST_INPUT = z.object({});

const AUTOMATION_UPDATE_INPUT = z.object({
  automationId: z
    .string()
    .min(1)
    .describe("Automation id from automation-list."),
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(AUTOMATION_PROMPT_MAX_LENGTH)
    .optional()
    .describe("The new instruction of every run."),
  name: z
    .string()
    .trim()
    .min(1)
    .max(AUTOMATION_NAME_MAX_LENGTH)
    .nullable()
    .optional()
    .describe(
      "The new name; null goes back to the one derived from the prompt."
    ),
  projectId: z
    .string()
    .min(1)
    .nullable()
    .optional()
    .describe("The new Project; null clears it and uses the Bot default."),
  model: modelRefSchema
    .nullable()
    .optional()
    .describe("The new model; null uses the Bot default."),
  modelEffort: z
    .string()
    .min(1)
    .nullable()
    .optional()
    .describe("The new reasoning effort; null clears it."),
  approvalPolicy: z
    .enum(APPROVAL_POLICIES)
    .optional()
    .describe("The new Approval Policy."),
  outputMode: z
    .enum(AUTOMATION_OUTPUT_MODES)
    .optional()
    .describe("The new output mode. Changing it never deletes earlier runs."),
  recurrence: recurrenceDraftSchema.optional().describe("The new rule."),
  enabled: z
    .boolean()
    .optional()
    .describe("Pause or resume. Resuming plans the next future time only."),
});

const AUTOMATION_DELETE_INPUT = z.object({
  automationId: z
    .string()
    .min(1)
    .describe("Automation id from automation-list."),
});

type AutomationCreateInput = z.infer<typeof AUTOMATION_CREATE_INPUT>;
type AutomationListInput = z.infer<typeof AUTOMATION_LIST_INPUT>;
type AutomationUpdateInput = z.infer<typeof AUTOMATION_UPDATE_INPUT>;
type AutomationDeleteInput = z.infer<typeof AUTOMATION_DELETE_INPUT>;

/** A row of the model-readable list. */
const describeAutomation = (
  automation: AutomationToolSummary,
  now: number
): string => {
  const state = automation.enabled
    ? `in ${formatAge(automation.dueAt - now)}`
    : "paused";

  return `${automation.id} — ${automation.name} — ${renderRecurrence(
    automation.recurrence
  )} — ${automation.outputMode} — ${state} — ${automation.prompt}`;
};

/** Metadata the tools return, without a second shape for each tool. */
const publicSummary = (automation: AutomationToolSummary) => automation;

type AutomationToolDeps = {
  agentContext: ToolEnvironment;
  /** The Approval Policy of this session; the fallback when the call names none. */
  approvalPolicy: () => ApprovalPolicy;
};

const createAutomationCreateTool = ({
  agentContext,
  approvalPolicy,
}: AutomationToolDeps) => {
  const automations = requireAutomations(agentContext);

  return tool<
    AutomationCreateInput,
    ToolOutput<string, AutomationMetadata>,
    AgentContext
  >({
    description: AUTOMATION_CREATE_DESCRIPTION,
    inputSchema: AUTOMATION_CREATE_INPUT,
    execute: async (input) => {
      const context = callContext(agentContext);
      // An omitted field follows this run: the same Project, Model, effort, and
      // policy. The Bot is the only scope a call cannot name.
      const projectId = input.projectId ?? agentContext.projectId;
      const model = input.model ?? agentContext.model;
      const modelEffort = input.modelEffort ?? agentContext.modelEffort;
      const request: AutomationCreateRequest = {
        prompt: input.prompt,
        recurrence: input.recurrence,
        approvalPolicy: input.approvalPolicy ?? approvalPolicy(),
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(projectId === undefined ? {} : { projectId }),
        ...(model === undefined ? {} : { model }),
        ...(modelEffort === undefined ? {} : { modelEffort }),
        ...(input.outputMode === undefined
          ? {}
          : { outputMode: input.outputMode }),
      };
      const automation = await automations.create(request, context);

      return {
        output: `automation ${automation.id} created (${renderRecurrence(
          automation.recurrence
        )}, ${automation.outputMode}). First run in ${formatAge(
          automation.dueAt - Date.now()
        )}.`,
        code: "ok" as const,
        metadata: { automation: publicSummary(automation) },
      };
    },
    toModelOutput({ output }) {
      return { type: "text", value: output.output };
    },
  });
};

const createAutomationListTool = ({ agentContext }: AutomationToolDeps) => {
  const automations = requireAutomations(agentContext);

  return tool<
    AutomationListInput,
    ToolOutput<string, AutomationListMetadata>,
    AgentContext
  >({
    description: AUTOMATION_LIST_DESCRIPTION,
    inputSchema: AUTOMATION_LIST_INPUT,
    execute: async () => {
      const { botId } = callContext(agentContext);
      const rows = await automations.list({ botId });
      const now = Date.now();

      return {
        output:
          rows.length === 0
            ? "(no automations)"
            : rows.map((row) => describeAutomation(row, now)).join("\n"),
        code: "ok" as const,
        metadata: { count: rows.length },
      };
    },
    toModelOutput({ output }) {
      return { type: "text", value: output.output };
    },
  });
};

const createAutomationUpdateTool = ({ agentContext }: AutomationToolDeps) => {
  const automations = requireAutomations(agentContext);

  return tool<
    AutomationUpdateInput,
    ToolOutput<string, AutomationMetadata>,
    AgentContext
  >({
    description: AUTOMATION_UPDATE_DESCRIPTION,
    inputSchema: AUTOMATION_UPDATE_INPUT,
    execute: async ({ automationId, ...patch }) => {
      const context = callContext(agentContext);
      // The assignment builds the request without a key for each absent field,
      // so "not sent" and "sent as null" stay different.
      const request: AutomationUpdateRequest = {
        automationId,
        ...(patch.prompt === undefined ? {} : { prompt: patch.prompt }),
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.projectId === undefined
          ? {}
          : { projectId: patch.projectId }),
        ...(patch.model === undefined ? {} : { model: patch.model }),
        ...(patch.modelEffort === undefined
          ? {}
          : { modelEffort: patch.modelEffort }),
        ...(patch.approvalPolicy === undefined
          ? {}
          : { approvalPolicy: patch.approvalPolicy }),
        ...(patch.outputMode === undefined
          ? {}
          : { outputMode: patch.outputMode }),
        ...(patch.recurrence === undefined
          ? {}
          : { recurrence: patch.recurrence }),
        ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
      };
      const automation = await automations.update(request, context);
      const state = automation.enabled
        ? `next run in ${formatAge(automation.dueAt - Date.now())}`
        : "paused";

      return {
        output: `automation ${automation.id} updated (${renderRecurrence(
          automation.recurrence
        )}, ${state}).`,
        code: "ok" as const,
        metadata: { automation: publicSummary(automation) },
      };
    },
    toModelOutput({ output }) {
      return { type: "text", value: output.output };
    },
  });
};

const createAutomationDeleteTool = ({ agentContext }: AutomationToolDeps) => {
  const automations = requireAutomations(agentContext);

  return tool<
    AutomationDeleteInput,
    ToolOutput<string, AutomationDeleteMetadata>,
    AgentContext
  >({
    description: AUTOMATION_DELETE_DESCRIPTION,
    inputSchema: AUTOMATION_DELETE_INPUT,
    execute: async ({ automationId }) => {
      const { botId } = callContext(agentContext);
      const deleted = await automations.delete({ botId, automationId });

      return {
        output: deleted
          ? `deleted automation ${automationId} and its runs`
          : `automation ${automationId} was not found`,
        code: "ok" as const,
        metadata: { deleted },
      };
    },
    toModelOutput({ output }) {
      return { type: "text", value: output.output };
    },
  });
};

/**
 * The four Automation tools.
 *
 * They are Bot-scoped: the port refuses an id of another Bot, so a chat can only
 * manage the Automations of the Bot it belongs to. The creating chat is recorded
 * as provenance, and the Automation outlives it.
 * @param props - The tool environment of the run.
 */
export const createAutomationTools = (props: AutomationToolDeps) => ({
  "automation-create": createAutomationCreateTool(props),
  "automation-list": createAutomationListTool(props),
  "automation-update": createAutomationUpdateTool(props),
  "automation-delete": createAutomationDeleteTool(props),
});

export type AutomationTools = ReturnType<typeof createAutomationTools>;
