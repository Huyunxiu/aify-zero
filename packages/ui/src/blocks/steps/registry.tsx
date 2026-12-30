import { isAgentToolPart } from "@workspace/agent-client";
import type { AgentAssistantTurn, AgentToolSet } from "@workspace/agent-client";
import type { ComponentType } from "react";

import { CompactionStep } from "./compaction";
import { CreateSubagentStep } from "./create-subagent";
import { DeleteFileStep } from "./delete-file";
import { EditFileStep } from "./edit-file";
import { ExtensionStepView } from "./extension";
import { FallbackToolStep } from "./fallback-tool";
import { GlobStep } from "./glob";
import { GrepStep } from "./grep";
import { JobsStep } from "./jobs";
import { LoadSkillStep } from "./load-skill";
import { MemoryStep } from "./memory";
import { NoteStep } from "./note";
import { PresentDeliverableStep } from "./present-deliverable";
import { QuestionnaireStep } from "./questionnaire";
import { ReadFileStep } from "./read-file";
import { ReasoningStep } from "./reasoning";
import { RetryStep } from "./retry";
import { ShellToolStep } from "./shell-tool";
import type { StepPart, StepViewComponent, StepViewProps } from "./types";
import { WebFetchStep } from "./web-fetch";
import { WriteFileStep } from "./write-file";

/**
 * One view per part, and no fewer.
 *
 * A part the protocol gains has to arrive with a view, or this record no longer
 * describes the union and fails to compile. That is the point: a tool or a part
 * kind that silently renders nothing is a bug the type system can catch.
 */
export type StepViews = {
  [TYPE in StepPart["type"]]: StepViewComponent<TYPE>;
};

/** The parts that draw nothing: the protocol keeps them, this transcript does not show them. */
const NothingStep: StepViewComponent<StepPart["type"]> = () => null;

export const stepViews: StepViews = {
  compaction: CompactionStep,
  // A provider's own content, and a title the transcript never shows beside its
  // steps. Their silence is a decision, so it is written down rather than left
  // to a default branch.
  custom: NothingStep,
  extension: ExtensionStepView,
  "session.title": NothingStep,
  reasoning: ReasoningStep,
  retry: RetryStep,
  text: NoteStep,

  "dynamic-tool": FallbackToolStep,
  "tool-bash": ShellToolStep,
  "tool-call-tool": FallbackToolStep,
  "tool-create-bot": FallbackToolStep,
  "tool-list-agents": FallbackToolStep,
  "tool-send-message": FallbackToolStep,
  "tool-stop-agent": FallbackToolStep,
  "tool-delete-file": DeleteFileStep,
  "tool-edit-file": EditFileStep,
  "tool-get-bot": FallbackToolStep,
  "tool-glob": GlobStep,
  "tool-grep": GrepStep,
  "tool-job-kill": JobsStep,
  "tool-job-list": JobsStep,
  "tool-job-output": JobsStep,
  "tool-list-bots": FallbackToolStep,
  "tool-load-skill": LoadSkillStep,
  "tool-memory-delete": MemoryStep,
  "tool-memory-edit": MemoryStep,
  "tool-memory-list": MemoryStep,
  "tool-memory-read": MemoryStep,
  "tool-memory-write": MemoryStep,
  "tool-read-transcript": MemoryStep,
  "tool-search-transcripts": MemoryStep,
  "tool-powershell": ShellToolStep,
  "tool-present-deliverable": PresentDeliverableStep,
  "tool-questionnaire": QuestionnaireStep,
  "tool-read-file": ReadFileStep,
  "tool-search-tools": FallbackToolStep,
  "tool-create-subagent": CreateSubagentStep,
  // A transcript written before the tools were split still holds calls under the
  // old name. They read as ordinary tool calls: the old view is gone, not aliased.
  "tool-task": FallbackToolStep,
  "tool-trace-inspect": FallbackToolStep,
  "tool-trace-overview": FallbackToolStep,
  "tool-trace-query": FallbackToolStep,
  "tool-update-bot": FallbackToolStep,
  "tool-web-fetch": WebFetchStep,
  "tool-write-file": WriteFileStep,
};

/**
 * The part types that draw nothing, read off the table.
 *
 * A story that lists every view, and the test that keeps that list complete,
 * read this set instead of restating the silence: the table above stays the one
 * place that decides a part draws nothing.
 */
export const silentStepTypes: ReadonlySet<string> = new Set(
  Object.entries(stepViews)
    .filter(([, view]) => view === NothingStep)
    .map(([type]) => type)
);

type RuntimeStepView = StepViewComponent<StepPart["type"]>;

/**
 * The view for a part, including the fallback for an unknown call.
 *
 * A key read at run time is the one gap TypeScript cannot close. The table's
 * own type keeps every entry honest; this cast only widens the key lookup.
 */
const runtimeViewFor = (part: StepPart): RuntimeStepView | undefined => {
  const view = (
    stepViews as unknown as Record<
      string,
      ComponentType<StepViewProps> | undefined
    >
  )[part.type];

  if (view !== undefined) {
    return view as RuntimeStepView;
  }

  return isAgentToolPart(part)
    ? (FallbackToolStep as unknown as RuntimeStepView)
    : undefined;
};

/**
 * The view for one part.
 *
 * The table is exhaustive over the parts the protocol declares, and a part type
 * added there fails to compile. A transcript can still hold a call the union
 * cannot name: a host tool arrives as `tool-<server>__<tool>`, and a turn written
 * by another version carries whatever tools that version had. Those are still
 * calls, so they read as one. A part the table cannot name that is not a call
 * draws nothing — which is what the chain did before this table existed.
 */
export const viewFor = (part: StepPart): ComponentType<StepViewProps> =>
  runtimeViewFor(part) ?? NothingStep;

/**
 * Whether the step chain draws this part.
 *
 * The registered view decides. A view that draws nothing is not visible, and a
 * view can narrow its own visibility, as an extension does when it is silent.
 */
export const isVisibleStepPart = (part: StepPart): boolean => {
  const view = runtimeViewFor(part);
  if (view === undefined || view === NothingStep) {
    return false;
  }
  return view.isVisible?.(part) ?? true;
};

/** The concise label a running header shows for one part. */
const activeLabelOf = (part: StepPart): string | undefined => {
  const view = runtimeViewFor(part);
  return view?.activeLabel?.(part);
};

/**
 * Describes the last visible part of a running assistant turn for its collapsed
 * chain header.
 */
export function describeActiveStep(
  turn: AgentAssistantTurn<AgentToolSet>
): string | undefined {
  for (let stepIdx = turn.content.length - 1; stepIdx >= 0; stepIdx -= 1) {
    const step = turn.content[stepIdx];
    if (!step || step.type === "steering") {
      continue;
    }

    for (let partIdx = step.content.length - 1; partIdx >= 0; partIdx -= 1) {
      const part = step.content[partIdx];
      if (!part || !isVisibleStepPart(part)) {
        continue;
      }
      const label = activeLabelOf(part);
      if (label !== undefined) {
        return label;
      }
    }
  }

  return undefined;
}

/**
 * Draws one step of the chain.
 *
 * The cast in `runtimeViewFor` closes the one gap TypeScript cannot: a key
 * looked up at run time. The table's own type is what keeps that cast honest,
 * because every entry accepts exactly the part its key names.
 */
export const StepView = ({ part, ...props }: StepViewProps) => {
  const View = viewFor(part);

  return <View part={part} {...props} />;
};
