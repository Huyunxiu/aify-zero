import {
  AUTOMATION_NAME_MAX_LENGTH,
  AUTOMATION_OUTPUT_MODES,
  AUTOMATION_PROMPT_MAX_LENGTH,
  APPROVAL_POLICIES,
  isAutomationWindowEnded,
  recurrenceDraftSchema,
  renderRecurrence,
} from "@workspace/agent-client";
import type { ApprovalPolicy } from "@workspace/agent-client";
import { tool } from "ai";
import { z } from "zod";

import type { AgentContext } from "../agent-context";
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
- \`daily\`, \`weekly\`, and \`monthly\` take a local time and an IANA time zone. Omit the time zone to use the user's own.
- \`hourly\` takes \`minute\` from 0 to 59 and an IANA time zone. It fires at that minute of each local hour.
- \`weekly\` takes ISO weekdays; \`[1,2,3,4,5]\` is every weekday.
- \`monthly\` takes \`day\` from 1 to 31. A month without the day uses its last day.
- \`interval\` repeats on an absolute cadence, at least 60 seconds.
- \`startsAt\` and \`endsAt\` optionally bound the Firing Window. Each is an ISO 8601 date-time with a UTC offset, and both ends count. A missing bound is open on that side.
- \`outputMode\` is "merged" (one continuing session, the default) or "isolated" (a new session per run).
- An omitted \`projectId\` runs without a Project (using \`computerId\`, or the Bot's default Computer, or Local Computer). An omitted \`model\`, \`modelEffort\`, or \`approvalPolicy\` follows the current Bot.
- The Automation belongs to this Bot, not to this chat. Deleting this chat keeps it.
- It fires on time and up to one minute late. After downtime, missed runs collapse into one.
`;

const AUTOMATION_LIST_DESCRIPTION = `
List this Bot's Automations.

- Every row shows its id, name, rule, window, state, and next firing.
- Use it before \`automation-update\` or \`automation-delete\` when you do not know the id.
`;

const AUTOMATION_UPDATE_DESCRIPTION = `
Change one Automation of this Bot.

- Send only the fields to change. An absent field keeps its value.
- \`name: null\` goes back to the name derived from the prompt.
- Changing \`recurrence\` or \`startsAt\` moves the next firing to the first time the new rule allows.
- A \`startsAt\` or \`endsAt\` of \`null\` clears that bound.
- Setting \`enabled: true\` on a paused Automation skips the runs it missed and plans the next future one.
- When no future firing fits the window, the Automation pauses and stays in the list.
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

const callContext = (
  environment: ToolEnvironment,
  approvalPolicy: () => ApprovalPolicy
) => {
  const { botId, sessionId } = environment;

  if (botId === undefined) {
    throw new Error(
      "automation tools require the owning Bot on the agent context"
    );
  }

  return { botId, sessionId, approvalPolicy: approvalPolicy() };
};

const modelRefSchema = z
  .object({
    providerId: z.string().min(1),
    modelId: z.string().min(1),
  })
  .strict();

const windowDateTimeSchema = z.iso
  .datetime({ offset: true })
  .describe(
    'ISO 8601 date-time with a UTC offset, for example "2026-12-24T09:00:00+08:00".'
  );

const windowBoundTimestamp = (value: string | null): number | null =>
  value === null ? null : Date.parse(value);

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
    .describe("The Project of the runs. Omit it to run without a Project."),
  computerId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Target Computer for a project-less Automation. Ignored when projectId is set."
    ),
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
  startsAt: windowDateTimeSchema
    .nullable()
    .optional()
    .describe("Optional start of the Firing Window. Omit it for no start."),
  endsAt: windowDateTimeSchema
    .nullable()
    .optional()
    .describe("Optional end of the Firing Window. Omit it for no end."),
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
    .describe("The new Project; null clears it to run without a Project."),
  computerId: z
    .string()
    .min(1)
    .nullable()
    .optional()
    .describe(
      "The new Computer for a project-less Automation; null follows the Bot default."
    ),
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
  startsAt: windowDateTimeSchema
    .nullable()
    .optional()
    .describe("The new start of the Firing Window; null clears it."),
  endsAt: windowDateTimeSchema
    .nullable()
    .optional()
    .describe("The new end of the Firing Window; null clears it."),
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

/** The Firing Window of one Automation in words for the model. */
const describeFiringWindow = (automation: AutomationToolSummary): string => {
  if (automation.startsAt === null && automation.endsAt === null) {
    return "";
  }

  const starts =
    automation.startsAt === null
      ? "open"
      : new Date(automation.startsAt).toISOString();
  const ends =
    automation.endsAt === null
      ? "open"
      : new Date(automation.endsAt).toISOString();

  return `, window ${starts} to ${ends}`;
};

/** The paused or ended state of an Automation. */
const pausedOrEndedState = (
  automation: AutomationToolSummary,
  now: number
): "ended" | "paused" =>
  isAutomationWindowEnded(automation, now) ? "ended" : "paused";

/** A row of the model-readable list. */
const describeAutomation = (
  automation: AutomationToolSummary,
  now: number
): string => {
  const state = automation.enabled
    ? `in ${formatAge(automation.dueAt - now)}`
    : pausedOrEndedState(automation, now);

  return `${automation.id} — ${automation.name} — ${renderRecurrence(
    automation.recurrence
  )}${describeFiringWindow(automation)} — ${automation.outputMode} — ${state} — ${automation.prompt}`;
};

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
      const context = callContext(agentContext, approvalPolicy);
      // An omitted field follows this run: the same Project, Computer (when project-less), Model, effort, and
      // policy. The Bot is the only scope a call cannot name.
      const projectId = input.projectId ?? agentContext.projectId;
      const computerId =
        projectId === undefined
          ? (input.computerId ?? agentContext.computerId)
          : undefined;
      const model = input.model ?? agentContext.model;
      const modelEffort = input.modelEffort ?? agentContext.modelEffort;
      const request: AutomationCreateRequest = {
        prompt: input.prompt,
        recurrence: input.recurrence,
        approvalPolicy: input.approvalPolicy ?? approvalPolicy(),
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(projectId === undefined ? {} : { projectId }),
        ...(computerId === undefined ? {} : { computerId }),
        ...(model === undefined ? {} : { model }),
        ...(modelEffort === undefined ? {} : { modelEffort }),
        ...(input.outputMode === undefined
          ? {}
          : { outputMode: input.outputMode }),
        ...(input.startsAt === undefined
          ? {}
          : { startsAt: windowBoundTimestamp(input.startsAt) }),
        ...(input.endsAt === undefined
          ? {}
          : { endsAt: windowBoundTimestamp(input.endsAt) }),
      };
      const automation = await automations.create(request, context);
      const now = Date.now();
      const state = automation.enabled
        ? `first run in ${formatAge(automation.dueAt - now)}`
        : pausedOrEndedState(automation, now);

      return {
        output: `automation ${automation.id} created (${renderRecurrence(
          automation.recurrence
        )}, ${automation.outputMode}). ${state}.`,
        code: "ok" as const,
        metadata: { automation },
      };
    },
    toModelOutput({ output }) {
      return { type: "text", value: output.output };
    },
  });
};

const createAutomationListTool = ({
  agentContext,
  approvalPolicy,
}: AutomationToolDeps) => {
  const automations = requireAutomations(agentContext);

  return tool<
    AutomationListInput,
    ToolOutput<string, AutomationListMetadata>,
    AgentContext
  >({
    description: AUTOMATION_LIST_DESCRIPTION,
    inputSchema: AUTOMATION_LIST_INPUT,
    execute: async () => {
      const { botId } = callContext(agentContext, approvalPolicy);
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

const createAutomationUpdateTool = ({
  agentContext,
  approvalPolicy,
}: AutomationToolDeps) => {
  const automations = requireAutomations(agentContext);

  return tool<
    AutomationUpdateInput,
    ToolOutput<string, AutomationMetadata>,
    AgentContext
  >({
    description: AUTOMATION_UPDATE_DESCRIPTION,
    inputSchema: AUTOMATION_UPDATE_INPUT,
    execute: async ({ automationId, ...patch }) => {
      const context = callContext(agentContext, approvalPolicy);
      // The assignment builds the request without a key for each absent field,
      // so "not sent" and "sent as null" stay different.
      const request: AutomationUpdateRequest = {
        automationId,
        ...(patch.prompt === undefined ? {} : { prompt: patch.prompt }),
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.projectId === undefined
          ? {}
          : { projectId: patch.projectId }),
        ...(patch.computerId === undefined
          ? {}
          : { computerId: patch.computerId }),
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
        ...(patch.startsAt === undefined
          ? {}
          : { startsAt: windowBoundTimestamp(patch.startsAt) }),
        ...(patch.endsAt === undefined
          ? {}
          : { endsAt: windowBoundTimestamp(patch.endsAt) }),
        ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
      };
      const automation = await automations.update(request, context);
      const now = Date.now();
      const state = automation.enabled
        ? `next run in ${formatAge(automation.dueAt - now)}`
        : pausedOrEndedState(automation, now);

      return {
        output: `automation ${automation.id} updated (${renderRecurrence(
          automation.recurrence
        )}, ${state}).`,
        code: "ok" as const,
        metadata: { automation },
      };
    },
    toModelOutput({ output }) {
      return { type: "text", value: output.output };
    },
  });
};

const createAutomationDeleteTool = ({
  agentContext,
  approvalPolicy,
}: AutomationToolDeps) => {
  const automations = requireAutomations(agentContext);

  return tool<
    AutomationDeleteInput,
    ToolOutput<string, AutomationDeleteMetadata>,
    AgentContext
  >({
    description: AUTOMATION_DELETE_DESCRIPTION,
    inputSchema: AUTOMATION_DELETE_INPUT,
    execute: async ({ automationId }) => {
      const { botId } = callContext(agentContext, approvalPolicy);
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
