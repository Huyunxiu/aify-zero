import {
  AutomationToolsError,
  strictestApprovalPolicy,
} from "@workspace/agent";
import type {
  AutomationCreateRequest,
  AutomationToolSummary,
  AutomationToolsCallContext,
  AutomationToolsPort,
  AutomationUpdateRequest,
} from "@workspace/agent";
import type { ApprovalPolicy } from "@workspace/agent-client";
import { deriveAutomationName } from "@workspace/agent-client";

import {
  AutomationModelRequiredError,
  AutomationNotFoundError,
  AutomationWindowInvalidError,
} from "../../storage/automation-store";
import type { AutomationStore } from "../../storage/automation-store";
import type { ComputerRepository } from "../computer/computer.repository";
import type { ProjectRepository } from "../project/project.repository";
import type { SettingsService } from "../settings/settings.service";
import type { AutomationService } from "./automation.service";

export interface AutomationToolsPortDeps {
  readonly store: AutomationStore;
  readonly projects: Pick<ProjectRepository, "findById">;
  readonly computers?: Pick<ComputerRepository, "findById">;
  readonly settings: Pick<SettingsService, "findConfiguredModel">;
  readonly deleteAutomation: AutomationService["deleteAutomation"];
}

/** The instruction every refused reference ends with. */
const OPTIONS_HINT =
  "Call automation-list to read the ids, and list-bots for the Projects and Models a Bot accepts.";

const refuse: (message: string) => never = (message) => {
  throw new AutomationToolsError(message);
};

const refuseWindowInvalid = (error: AutomationWindowInvalidError): never =>
  refuse(
    `The Firing Window cannot end before it starts: endsAt ${String(error.endsAt)}, startsAt ${String(error.startsAt)}.`
  );

/** One Automation as the management tools see it. */
const toSummary = (automation: {
  id: string;
  name: string | null;
  prompt: string;
  projectId: string | null;
  computerId: string | null;
  outputMode: AutomationToolSummary["outputMode"];
  recurrence: AutomationToolSummary["recurrence"];
  startsAt: AutomationToolSummary["startsAt"];
  endsAt: AutomationToolSummary["endsAt"];
  enabled: boolean;
  dueAt: number;
}): AutomationToolSummary => ({
  id: automation.id,
  name: automation.name ?? deriveAutomationName(automation.prompt),
  prompt: automation.prompt,
  projectId: automation.projectId,
  computerId: automation.computerId,
  outputMode: automation.outputMode,
  recurrence: automation.recurrence,
  startsAt: automation.startsAt,
  endsAt: automation.endsAt,
  enabled: automation.enabled,
  dueAt: automation.dueAt,
});

/**
 * The Automation management surface behind the four Bot tools.
 *
 * Every call is scoped to the Bot of the chat that makes it: an id of another
 * Bot is refused exactly like an id that does not exist, so a chat cannot learn
 * which Automations another Bot has.
 */
export function createAutomationToolsPort(
  deps: AutomationToolsPortDeps
): AutomationToolsPort {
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

  const assertComputer = async (
    computerId: string | null | undefined
  ): Promise<void> => {
    if (
      deps.computers === undefined ||
      typeof computerId !== "string" ||
      computerId.length === 0
    ) {
      return;
    }
    if ((await deps.computers.findById(computerId)) === null) {
      refuse(`No Computer has id "${computerId}".`);
    }
  };

  const assertModel = async (
    model: NonNullable<AutomationCreateRequest["model"]> | null | undefined
  ): Promise<void> => {
    if (model === null || model === undefined) {
      return;
    }
    if ((await deps.settings.findConfiguredModel(model)) === undefined) {
      refuse(
        `No active Model "${model.providerId}/${model.modelId}". ${OPTIONS_HINT}`
      );
    }
  };

  const assertApprovalPolicy = (
    requested: ApprovalPolicy | undefined,
    sessionPolicy: ApprovalPolicy
  ): void => {
    if (requested === undefined) {
      return;
    }
    if (strictestApprovalPolicy(sessionPolicy, requested) !== requested) {
      refuse(
        `The Approval Policy "${requested}" is looser than this session's policy "${sessionPolicy}". A session cannot grant an Automation more authority than it holds.`
      );
    }
  };

  type StoredAutomation = NonNullable<
    Awaited<ReturnType<AutomationStore["get"]>>
  >;

  /** The Automation of this Bot, or a refusal that names no other Bot's row. */
  const owned = async (
    automationId: string,
    botId: string
  ): Promise<StoredAutomation> => {
    const automation = await deps.store.get(automationId);

    if (automation === null || automation.botId !== botId) {
      refuse(`No Automation has id "${automationId}". ${OPTIONS_HINT}`);
    }

    return automation;
  };

  return {
    list: async ({ botId }) => {
      const rows = await deps.store.list({ botId });

      return rows.map(toSummary);
    },

    create: async (request, context: AutomationToolsCallContext) => {
      assertApprovalPolicy(request.approvalPolicy, context.approvalPolicy);
      await assertProject(request.projectId);
      if (request.projectId === null || request.projectId === undefined) {
        await assertComputer(request.computerId);
      }
      await assertModel(request.model);

      try {
        const automation = await deps.store.create({
          botId: context.botId,
          prompt: request.prompt,
          recurrence: request.recurrence,
          ...(request.name === undefined ? {} : { name: request.name }),
          ...(request.projectId === undefined
            ? {}
            : { projectId: request.projectId }),
          ...(request.computerId === undefined
            ? {}
            : { computerId: request.computerId }),
          ...(request.model === undefined ? {} : { model: request.model }),
          ...(request.modelEffort === undefined
            ? {}
            : { modelEffort: request.modelEffort }),
          ...(request.approvalPolicy === undefined
            ? {}
            : { approvalPolicy: request.approvalPolicy }),
          ...(request.outputMode === undefined
            ? {}
            : { outputMode: request.outputMode }),
          ...(request.startsAt === undefined
            ? {}
            : { startsAt: request.startsAt }),
          ...(request.endsAt === undefined ? {} : { endsAt: request.endsAt }),
          sourceSessionId: context.sessionId,
        });

        return toSummary(automation);
      } catch (error) {
        if (error instanceof AutomationModelRequiredError) {
          return refuse(
            `This Bot has no default Model, so pass one with "model". ${OPTIONS_HINT}`
          );
        }
        if (error instanceof AutomationWindowInvalidError) {
          return refuseWindowInvalid(error);
        }
        throw error;
      }
    },

    update: async (request: AutomationUpdateRequest, context) => {
      const stored = await owned(request.automationId, context.botId);
      // The ceiling applies to the policy the Automation has after this update,
      // not only to the field the caller sent. Otherwise a stricter session can
      // reword a looser Automation and its next run keeps that looser policy.
      // A patch that only lowers authority (disabling, renaming) is allowed.
      const changesExecution =
        request.prompt !== undefined ||
        request.projectId !== undefined ||
        request.computerId !== undefined ||
        request.model !== undefined ||
        request.modelEffort !== undefined ||
        request.approvalPolicy !== undefined ||
        request.recurrence !== undefined ||
        request.startsAt !== undefined ||
        request.endsAt !== undefined ||
        request.enabled === true;
      if (changesExecution) {
        assertApprovalPolicy(
          request.approvalPolicy ?? stored.approvalPolicy,
          context.approvalPolicy
        );
      }
      await assertProject(request.projectId);
      const effectiveProjectId =
        request.projectId === undefined ? stored.projectId : request.projectId;
      if (effectiveProjectId === null) {
        await assertComputer(request.computerId);
      }
      await assertModel(request.model);

      try {
        const automation = await deps.store.update(request.automationId, {
          ...(request.prompt === undefined ? {} : { prompt: request.prompt }),
          ...(request.name === undefined ? {} : { name: request.name }),
          ...(request.projectId === undefined
            ? {}
            : { projectId: request.projectId }),
          ...(request.computerId === undefined
            ? {}
            : { computerId: request.computerId }),
          ...(request.model === undefined ? {} : { model: request.model }),
          ...(request.modelEffort === undefined
            ? {}
            : { modelEffort: request.modelEffort }),
          ...(request.approvalPolicy === undefined
            ? {}
            : { approvalPolicy: request.approvalPolicy }),
          ...(request.outputMode === undefined
            ? {}
            : { outputMode: request.outputMode }),
          ...(request.recurrence === undefined
            ? {}
            : { recurrence: request.recurrence }),
          ...(request.startsAt === undefined
            ? {}
            : { startsAt: request.startsAt }),
          ...(request.endsAt === undefined ? {} : { endsAt: request.endsAt }),
          ...(request.enabled === undefined
            ? {}
            : { enabled: request.enabled }),
        });

        return toSummary(automation);
      } catch (error) {
        if (error instanceof AutomationNotFoundError) {
          return refuse(`No Automation has id "${request.automationId}".`);
        }
        if (error instanceof AutomationModelRequiredError) {
          return refuse(
            `This Bot has no default Model, so pass one with "model". ${OPTIONS_HINT}`
          );
        }
        if (error instanceof AutomationWindowInvalidError) {
          return refuseWindowInvalid(error);
        }
        throw error;
      }
    },

    delete: async ({ botId, automationId }) => {
      await owned(automationId, botId);
      const result = await deps.deleteAutomation(automationId);

      return result.deleted;
    },
  };
}
