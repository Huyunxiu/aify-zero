import { isAgentToolPart } from "@workspace/agent-client";
import type {
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentCompactionStep,
  AgentExtensionStep,
  AgentTextPart,
  AgentToolSet,
  NumberedStep,
  SubagentDelegateBot,
} from "@workspace/agent-client";
import { extractPluginHookGuardFailure } from "@workspace/shared/plugin";
import type { PluginViewUiRef } from "@workspace/shared/plugin";

import type { TurnStepsState } from "../../lib/session/session-client";
import {
  delegateBotOf,
  subagentSessionIdOf,
} from "../../lib/session/subagent-call";
import type { StepPart } from "../steps/types";
import type { StepRow } from "./tool-step";

/** A step belonging to an assistant turn. */
export type AssistantStepItem =
  | AgentAssistantStep<AgentToolSet>
  | AgentCompactionStep
  | AgentExtensionStep;

/** Any step stored in `AgentAssistantTurn["content"]`. */
export type TurnContentStep =
  AgentAssistantTurn<AgentToolSet>["content"][number];

/** Uniquely identifies one text part inside one step so it renders outside the chain only. */
export type AnswerPartKey = {
  readonly stepId: string;
  readonly partIndex: number;
};

/** One started child subagent surfaced under a collapsed chain header. */
export type SurfacedSubagentItem = {
  readonly part: Extract<
    AgentAssistantStep<AgentToolSet>["content"][number],
    { type: "tool-create-subagent" }
  >;
  readonly step: AgentAssistantStep<AgentToolSet>;
  readonly subagentSessionId: string;
  readonly title: string;
  readonly subagentType?: string;
  /** The custom Bot that ran it, when the call started one. */
  readonly delegateBot?: SubagentDelegateBot;
};

const isNonEmptyTextPart = (
  part: { type: string } & Record<string, unknown>
): part is AgentTextPart =>
  part.type === "text" &&
  typeof part.text === "string" &&
  part.text.trim().length > 0;

/**
 * Splits assistant steps into intermediate chain entries and the final answer text.
 *
 * Only the last non-empty text part across the turn renders outside the chain as
 * the reply; earlier text parts stay inside the chain as notes.
 */
export function splitAssistantSteps(steps: readonly TurnContentStep[]): {
  entries: StepRow[];
  answerPart: AgentTextPart | undefined;
  answerKey: AnswerPartKey | undefined;
} {
  let answerPart: AgentTextPart | undefined;
  let answerKey: AnswerPartKey | undefined;

  for (const step of steps) {
    if (step.type !== "assistant") {
      continue;
    }
    for (const [partIndex, part] of step.content.entries()) {
      if (isNonEmptyTextPart(part)) {
        answerPart = part;
        answerKey = { stepId: step.id, partIndex };
      }
    }
  }

  const entries: StepRow[] = [];
  for (const step of steps) {
    if (step.type === "steering") {
      continue;
    }
    for (const [partIndex, part] of step.content.entries()) {
      if (
        answerKey !== undefined &&
        step.id === answerKey.stepId &&
        partIndex === answerKey.partIndex
      ) {
        continue;
      }
      entries.push({ part, step });
    }
  }

  return { entries, answerPart, answerKey };
}

/**
 * Whether opening a chain must ask the session client for its first step page.
 *
 * A missing state means the turn needs no page: its whole chain came with the
 * turn. A loaded chain and a page already in flight need nothing either.
 *
 * @param isExpanded - whether the chain is now open.
 * @param state - the paged steps of this turn, when the transcript paginates them.
 * @returns true when the caller must request the first page.
 */
export function shouldLoadStepsOnExpand(
  isExpanded: boolean,
  state?: TurnStepsState
): boolean {
  return isExpanded && state !== undefined && !state.loaded && !state.loading;
}

/**
 * Merges paginated step-chain rows with any newer or updated live steps on the
 * turn, keeping chronological order and removing the surfaced answer text part.
 */
export function buildChainEntries(
  paginatedSteps: readonly NumberedStep[] | undefined,
  stepsOnTurn: readonly TurnContentStep[],
  answerKey: AnswerPartKey | undefined
): StepRow[] {
  let orderedSteps: AssistantStepItem[];
  const assistantStepsOnTurn = stepsOnTurn.filter(
    (step): step is AssistantStepItem => step.type !== "steering"
  );

  if (paginatedSteps === undefined) {
    orderedSteps = [...assistantStepsOnTurn];
  } else {
    const liveById = new Map(
      assistantStepsOnTurn.map((step) => [step.id, step])
    );
    const seenIds = new Set<string>();
    orderedSteps = [];

    for (const entry of paginatedSteps) {
      if (entry.step.type === "steering") {
        continue;
      }
      const candidate =
        liveById.get(entry.step.id) ?? (entry.step as AssistantStepItem);
      if (seenIds.has(candidate.id)) {
        continue;
      }
      seenIds.add(candidate.id);
      orderedSteps.push(candidate);
    }

    for (const step of assistantStepsOnTurn) {
      if (!seenIds.has(step.id)) {
        seenIds.add(step.id);
        orderedSteps.push(step);
      }
    }
  }

  const entries: StepRow[] = [];
  for (const step of orderedSteps) {
    for (const [partIndex, part] of step.content.entries()) {
      if (
        answerKey !== undefined &&
        step.id === answerKey.stepId &&
        partIndex === answerKey.partIndex
      ) {
        continue;
      }
      entries.push({ part, step });
    }
  }

  return entries;
}

/** Collects started subagent calls in step order, deduplicated by child session id. */
export function extractSurfacedSubagents(
  steps: readonly TurnContentStep[]
): SurfacedSubagentItem[] {
  const seen = new Set<string>();
  const surfaced: SurfacedSubagentItem[] = [];

  for (const step of steps) {
    if (step.type !== "assistant") {
      continue;
    }
    for (const part of step.content) {
      if (part.type !== "tool-create-subagent") {
        continue;
      }
      const subagentSessionId = subagentSessionIdOf(part);
      if (!subagentSessionId || seen.has(subagentSessionId)) {
        continue;
      }
      seen.add(subagentSessionId);
      const delegateBot = delegateBotOf(part);
      surfaced.push({
        part,
        step,
        subagentSessionId,
        title: part.input?.description ?? part.input?.bot_id ?? "Subagent",
        ...(part.input?.subagent_type === undefined
          ? {}
          : { subagentType: part.input.subagent_type }),
        ...(delegateBot === undefined ? {} : { delegateBot }),
      });
    }
  }

  return surfaced;
}

/** Collects pending user approvals and questionnaires to surface outside collapsed chains. */
export function extractPendingApprovals(
  steps: readonly TurnContentStep[]
): StepRow[] {
  const pending: StepRow[] = [];

  for (const step of steps) {
    if (step.type !== "assistant") {
      continue;
    }
    for (const part of step.content) {
      if (
        isAgentToolPart(part) &&
        ((part.state === "approval-requested" && !part.approval.isAutomatic) ||
          (part.state === "output-denied" &&
            extractPluginHookGuardFailure(
              part.extensions as Readonly<Record<string, unknown>> | undefined
            ) !== null))
      ) {
        pending.push({ part: part as StepPart, step });
      }
    }
  }

  return pending;
}

export interface StreamingPluginToolItem {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly partialInput?: string;
}

/**
 * Extract completed `PluginViewUiRef` items (from both direct `dynamic-tool` and
 * deferred `tool-call-tool` outputs) plus active `input-streaming` UI tool calls.
 */
export function extractTurnPluginViews(
  steps: readonly TurnContentStep[],
  uiToolNames?: ReadonlySet<string>
): {
  readonly views: readonly PluginViewUiRef[];
  readonly viewsByHandle: ReadonlyMap<string, PluginViewUiRef>;
  readonly rawTextByHandle: ReadonlyMap<string, string>;
  readonly streaming: readonly StreamingPluginToolItem[];
} {
  const views: PluginViewUiRef[] = [];
  const viewsByHandle = new Map<string, PluginViewUiRef>();
  const rawTextByHandle = new Map<string, string>();
  const streaming: StreamingPluginToolItem[] = [];

  for (const step of steps) {
    if (step.type !== "assistant") {
      continue;
    }
    for (const part of step.content) {
      if (!isAgentToolPart(part)) {
        continue;
      }
      if (part.state === "output-available") {
        const output = part.output as
          | {
              output?: unknown;
              metadata?: { uiRef?: PluginViewUiRef };
            }
          | undefined;
        const uiRef = output?.metadata?.uiRef;
        if (uiRef && !viewsByHandle.has(uiRef.viewHandle)) {
          views.push(uiRef);
          viewsByHandle.set(uiRef.viewHandle, uiRef);
          if (typeof output?.output === "string") {
            rawTextByHandle.set(uiRef.viewHandle, output.output);
          }
        }
      } else if (part.state === "input-streaming") {
        const partRec = part as {
          toolCallId?: string;
          toolName?: string;
          input?: unknown;
        };
        const displayedName =
          part.type === "tool-call-tool"
            ? ((part.input as { name?: string } | undefined)?.name ??
              "call-tool")
            : (partRec.toolName ?? part.type);
        const partial =
          partRec.input === undefined
            ? undefined
            : typeof partRec.input === "string"
              ? partRec.input
              : JSON.stringify(partRec.input, null, 2);
        if (
          uiToolNames !== undefined
            ? uiToolNames.has(displayedName) ||
              uiToolNames.has(displayedName.split("__").pop() ?? "")
            : displayedName.includes("__")
        ) {
          streaming.push({
            toolCallId: partRec.toolCallId ?? displayedName,
            toolName: displayedName,
            ...(partial === undefined ? {} : { partialInput: partial }),
          });
        }
      }
    }
  }

  return { views, viewsByHandle, rawTextByHandle, streaming };
}
