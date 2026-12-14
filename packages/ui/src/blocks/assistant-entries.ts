import { isAgentToolPart } from "@workspace/agent-client";
import type {
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentCompactionStep,
  AgentExtensionStep,
  AgentTextPart,
  AgentToolPart,
  AgentToolSet,
  AgentTurn,
  NumberedStep,
  SubagentDelegateBot,
} from "@workspace/agent-client";

import type { TurnStepsState } from "../lib/session-client";
import { delegateBotOf, subagentSessionIdOf } from "../lib/subagent-call";
import type { StepPart } from "./steps/types";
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
        part.state === "approval-requested" &&
        !part.approval.isAutomatic
      ) {
        pending.push({ part: part as StepPart, step });
      }
    }
  }

  return pending;
}

function fileBasename(filePath: unknown): string | undefined {
  if (typeof filePath !== "string" || filePath.length === 0) {
    return undefined;
  }
  const normalized = filePath.replaceAll("\\", "/");
  const segments = normalized.split("/").filter(Boolean);
  return segments.at(-1);
}

/** A memory tool's row: its verb and the file it touched. */
const memoryLabel =
  (verb: string) =>
  (part: AgentToolPart<AgentToolSet>): string => {
    const { input } = part as { input?: { path?: unknown } };
    const name = fileBasename(input?.path);
    return name ? `${verb} memory ${name}` : `${verb} memory`;
  };

/** A Bot call names the Bot it reads or changes, when the input carries one. */
const botCallLabel =
  (field: "botId" | "name", verb: string) =>
  (part: AgentToolPart<AgentToolSet>): string => {
    const value = (part as { input?: Record<string, unknown> }).input?.[field];
    return typeof value === "string" && value.length > 0
      ? `${verb} ${value}`
      : verb;
  };

const TOOL_PART_LABEL: Record<
  AgentToolPart<AgentToolSet>["type"],
  string | ((part: AgentToolPart<AgentToolSet>) => string)
> = {
  "tool-read-file": (part) => {
    const name = fileBasename(
      (part as { input?: { path?: unknown } }).input?.path
    );
    return name ? `Read ${name}` : "Read file";
  },
  "tool-edit-file": (part) => {
    const name = fileBasename(
      (part as { input?: { path?: unknown } }).input?.path
    );
    return name ? `Edit ${name}` : "Edit file";
  },
  "tool-write-file": (part) => {
    const name = fileBasename(
      (part as { input?: { path?: unknown } }).input?.path
    );
    return name ? `Write ${name}` : "Write file";
  },
  "tool-delete-file": (part) => {
    const name = fileBasename(
      (part as { input?: { path?: unknown } }).input?.path
    );
    return name ? `Delete ${name}` : "Delete file";
  },
  "tool-bash": "Shell",
  "tool-powershell": "Shell",
  "tool-glob": "Glob",
  "tool-grep": "Grep",
  "tool-web-fetch": "Web fetch",
  "tool-create-subagent": (part) => {
    const desc = (part as { input?: { description?: unknown } }).input
      ?.description;
    return typeof desc === "string" && desc.length > 0
      ? `Subagent ${desc}`
      : "Subagent";
  },
  "tool-questionnaire": "Questionnaire",
  "tool-list-bots": "List Bots",
  "tool-get-bot": botCallLabel("botId", "Get Bot"),
  "tool-create-bot": botCallLabel("name", "Create Bot"),
  "tool-update-bot": botCallLabel("botId", "Update Bot"),
  "tool-load-skill": "Load skill",
  "tool-memory-list": "Memory list",
  "tool-memory-read": memoryLabel("Read"),
  "tool-memory-write": memoryLabel("Write"),
  "tool-memory-edit": memoryLabel("Edit"),
  "tool-memory-delete": memoryLabel("Delete"),
  "tool-search-transcripts": (part) => {
    const query = (part as { input?: { query?: unknown } }).input?.query;
    return typeof query === "string" && query.length > 0
      ? `Search transcripts: ${query}`
      : "Search transcripts";
  },
  "tool-read-transcript": "Read transcript",
  "tool-present-artifact": (part) => {
    const title = (part as { input?: { title?: unknown } }).input?.title;
    return typeof title === "string" && title.length > 0
      ? `Present ${title}`
      : "Present artifact";
  },
  "tool-job-kill": "Jobs",
  "tool-job-list": "Jobs",
  "tool-job-output": "Jobs",
  "dynamic-tool": (part) =>
    part.type === "dynamic-tool" ? part.toolName : "Tool",
  "tool-call-tool": "call-tool",
  "tool-list-agents": "list-agents",
  "tool-search-tools": "search-tools",
  "tool-send-message": "send-message",
  "tool-stop-agent": "stop-agent",
  "tool-task": "task",
};

function describeToolPart(part: AgentToolPart<AgentToolSet>): string {
  const formatter = TOOL_PART_LABEL[part.type];
  if (typeof formatter === "function") {
    return formatter(part);
  }
  return formatter;
}

/**
 * Produces a concise active-step label for a running collapsed chain header.
 */
export function describeActiveStep(
  turn: Extract<AgentTurn<AgentToolSet>, { type: "assistant" }>
): string | undefined {
  for (let stepIdx = turn.content.length - 1; stepIdx >= 0; stepIdx -= 1) {
    const step = turn.content[stepIdx];
    if (!step || step.type === "steering") {
      continue;
    }

    for (let partIdx = step.content.length - 1; partIdx >= 0; partIdx -= 1) {
      const part = step.content[partIdx];
      if (!part) {
        continue;
      }

      if (part.type === "compaction") {
        return "Compacting";
      }
      if (part.type === "reasoning") {
        return "Thinking";
      }
      if (part.type === "retry") {
        return "Retrying";
      }
      if (part.type === "extension") {
        if (part.visibility === "silent") {
          continue;
        }
        return part.fallback?.title ?? part.kind;
      }
      if (isAgentToolPart(part)) {
        return describeToolPart(part);
      }
      if (isNonEmptyTextPart(part)) {
        return "Writing";
      }
    }
  }

  return undefined;
}
