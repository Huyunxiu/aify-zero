import type {
  AgentAssistantPart,
  AgentCompactionPart,
  AgentToolSet,
  SessionStatus,
} from "@workspace/agent-client";
import type { ReactNode } from "react";

import type { QuestionnairePlacement } from "../approval/questionnaire";
import type {
  AgentStepStatus,
  ToolApprovalAnswer,
} from "../transcript/chain-of-turn";

/**
 * The parts a step view draws.
 *
 * An assistant step holds everything on the model's side; a compaction marker
 * is the one part an assistant turn carries in the place a step of its own
 * would stand. Nothing a user step holds reaches the chain: `assistant-entries`
 * turns a steering step into an entry of its own.
 */
export type StepPart = AgentAssistantPart<AgentToolSet> | AgentCompactionPart;

/** Answers a call the turn was held on. The caller resumes the turn. */
export type ToolRespond = (
  approvalId: string,
  approved: boolean,
  answer?: ToolApprovalAnswer
) => void;

/** The part a view for `TYPE` draws. */
type StepPartByType = {
  [TYPE in StepPart["type"]]: Extract<StepPart, { type: TYPE }>;
};

export type StepPartOf<TYPE extends StepPart["type"]> = StepPartByType[TYPE];

/**
 * What every view receives.
 *
 * `status` and `duration` are read once, by the message, because both are
 * answers about the record itself — every view would otherwise ask the same
 * question and get the same answer.
 */
export type StepViewProps<TYPE extends StepPart["type"] = StepPart["type"]> = {
  part: StepPartOf<TYPE>;
  status: AgentStepStatus;
  /** How long the step took, already formatted; absent when it is not known. */
  duration?: string;
  onRespond?: ToolRespond;
  /**
   * Where a held questionnaire draws its form. Only the questionnaire view
   * reads it, and every other view ignores it — the alternative is a second
   * props type for the one view that differs.
   */
  questionnairePlacement?: QuestionnairePlacement;
  /** Live child status when this step represents a started subagent. */
  subagentStatus?: SessionStatus;
};

/**
 * A step view and the judgments that belong to its part.
 *
 * The row wording and visibility are decided beside the component that draws
 * them. `activeLabel` is the concise text a running chain header shows while
 * this part is the active step. `isVisible` says whether the view draws the
 * part at all; absent means it always draws.
 */
export type StepViewComponent<TYPE extends StepPart["type"]> = ((
  props: StepViewProps<TYPE>
) => ReactNode) & {
  readonly activeLabel?: (part: StepPartOf<TYPE>) => string | undefined;
  readonly isVisible?: (part: StepPartOf<TYPE>) => boolean;
};
