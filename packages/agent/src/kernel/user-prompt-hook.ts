import {
  isAgentTextPart,
  isSystemStepSource,
  unrecordedRequestOf,
} from "@workspace/agent-client";
import type {
  AgentStreamEvent,
  AgentTurn,
  AgentUserTurn,
  ApprovalPolicy,
} from "@workspace/agent-client";

import type { AgentContext } from "../agent-context";
import type { HookContext, HooksManager } from "../hooks-manager";
import type { AgentStore } from "../storage";
import type { AgentToolSet } from "../types";
import { generateEventId, generateStepId } from "../utils/id-util";
import { ZERO_USAGE } from "./usage";

export interface UserPromptHookOutcome {
  deniedReason?: string;
  additionalContext?: string;
}

export function isHumanUserTurn(
  turn: AgentTurn<AgentToolSet> | undefined
): turn is AgentUserTurn {
  return (
    turn !== undefined &&
    turn.type === "user" &&
    turn.content.length > 0 &&
    !turn.content.some((step) => isSystemStepSource(step.source))
  );
}

export function extractUserTurnText(turn: AgentUserTurn): string {
  return turn.content
    .flatMap((step) => step.content)
    .filter(isAgentTextPart)
    .map((part) => part.text)
    .join("\n");
}

/**
 * Evaluates registered `user_prompt` hooks for one real Operator user turn.
 * System-originated turns are skipped.
 */
export async function evaluateUserPromptHook(input: {
  hooks: HooksManager;
  extensionApi: HookContext;
  sessionId: string;
  context: AgentContext;
  approvalPolicy: ApprovalPolicy;
  userTurn: AgentUserTurn;
}): Promise<UserPromptHookOutcome> {
  if (
    !input.hooks.hasListeners("user_prompt") ||
    !isHumanUserTurn(input.userTurn)
  ) {
    return {};
  }

  const promptResults = await input.hooks.emitAsyncHooks(
    "user_prompt",
    {
      sessionId: input.sessionId,
      sessionKind: input.context.sessionKind,
      approvalPolicy: input.approvalPolicy,
      projectDir: input.context.primaryProjectDir,
      turnId: input.userTurn.id,
      userPrompt: extractUserTurnText(input.userTurn),
    },
    input.extensionApi
  );
  const denied = promptResults.find((item) => item.decision === "deny");
  if (denied) {
    return {
      deniedReason: denied.reason ?? "User prompt blocked by a Plugin Hook.",
    };
  }

  const hiddenBlocks = promptResults
    .map((item) => item.additionalContext)
    .filter((text): text is string => text !== undefined && text !== "");
  if (hiddenBlocks.length === 0) {
    return {};
  }

  return { additionalContext: hiddenBlocks.join("\n\n") };
}

/**
 * Evaluates `user_prompt` hooks for a user turn, attaches any returned hidden
 * `modelContext` to the last step, and persists that step when `persistTurn`
 * is true (including `stepIds` so `TurnStore.updateTurn` settles the step).
 */
export async function applyUserPromptHook(input: {
  hooks: HooksManager;
  extensionApi: HookContext;
  store: AgentStore;
  sessionId: string;
  context: AgentContext;
  approvalPolicy: ApprovalPolicy;
  userTurn: AgentUserTurn;
  persistTurn: boolean;
}): Promise<UserPromptHookOutcome> {
  const outcome = await evaluateUserPromptHook(input);
  if (
    outcome.deniedReason === undefined &&
    outcome.additionalContext !== undefined
  ) {
    const lastStep = input.userTurn.content.at(-1);
    if (lastStep) {
      lastStep.modelContext = outcome.additionalContext;
      if (input.persistTurn) {
        await input.store.updateTurn(
          input.sessionId,
          input.userTurn.id,
          input.userTurn,
          { stepIds: new Set([lastStep.id]) }
        );
      }
    }
  }
  return outcome;
}

/**
 * Writes a single text assistant step that explains a denied user prompt
 * without calling the model.
 */
export async function writeDeniedAssistantStep(input: {
  turnId: string;
  reason: string;
  model: AgentContext["model"];
  approvalPolicy: ApprovalPolicy;
  write: (event: AgentStreamEvent<AgentToolSet>) => Promise<void>;
  startedAt?: number;
}): Promise<void> {
  const startedAt = input.startedAt ?? Date.now();
  const stepId = generateStepId();
  const textId = generateEventId();

  await input.write({
    type: "step.start",
    turnId: input.turnId,
    stepId,
    stepType: "assistant",
    request: unrecordedRequestOf(input.model.modelId, {
      providerId: input.model.providerId,
      approvalPolicy: input.approvalPolicy,
    }),
    createdAt: startedAt,
  });
  await input.write({
    type: "text.start",
    turnId: input.turnId,
    stepId,
    id: textId,
    createdAt: startedAt,
  });
  await input.write({
    type: "text.delta",
    turnId: input.turnId,
    stepId,
    id: textId,
    text: input.reason,
    createdAt: startedAt,
  });
  await input.write({
    type: "text.end",
    turnId: input.turnId,
    stepId,
    id: textId,
    createdAt: startedAt,
  });
  await input.write({
    type: "step.finish",
    turnId: input.turnId,
    stepId,
    status: "done",
    usage: ZERO_USAGE,
    finishReason: "stop",
    createdAt: Date.now(),
  });
}
