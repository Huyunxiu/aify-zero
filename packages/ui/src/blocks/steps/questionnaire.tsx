import type { ReactNode } from "react";

import {
  QuestionnaireCard,
  QuestionnaireSummary,
} from "../approval/questionnaire";
import { ToolPartError } from "../transcript/tool-panels";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { StepIcon } from "./step-icon";
import { finishedOutput } from "./summary";
import type { StepPartOf } from "./types";
import { defineStepView } from "./view";

const ACTION = "Questionnaire";

export const questionnaireSummary = (
  part: StepPartOf<"tool-questionnaire">
): ReactNode | undefined => {
  if (part.state === "approval-requested" && !part.approval.isAutomatic) {
    return "awaiting answers";
  }
  if (part.state === "approval-responded") {
    return part.approval.approved ? "answers submitted" : "declined";
  }
  if (part.state === "output-denied") {
    return "declined";
  }

  const metadata = finishedOutput(part)?.metadata;
  if (metadata?.status !== "submitted") {
    return undefined;
  }

  return `${metadata.answered}/${metadata.total} answered`;
};

/**
 * A questionnaire the model put to the user.
 *
 * The form stands outside the step, where the answer is given, and the answer
 * is what feeds the approval — a generic approve-and-deny strip would send a
 * decision with no answers attached. So this view is the one tool step with no
 * approval strip, and it takes the whole row back from the shell for its card.
 */
export const QuestionnaireStep = defineStepView<"tool-questionnaire">(
  ({
    part,
    status,
    duration,
    onRespond,
    questionnairePlacement = "inline",
  }) => (
    <>
      <StepShell
        body={
          <StepFrame
            duration={duration}
            status={status}
            summary={questionnaireSummary(part)}
            title={ACTION}
          >
            <QuestionnaireSummary headless part={part} />
            <ToolPartError part={part} />
          </StepFrame>
        }
        duration={duration}
        icon={<StepIcon name="questionnaire" />}
        label={
          <StepLabel
            action={ACTION}
            detail={part.input?.title ?? part.input?.questions?.[0]?.prompt}
          />
        }
        status={status}
        summary={questionnaireSummary(part)}
      />
      {questionnairePlacement === "inline" && (
        <QuestionnaireCard onRespond={onRespond} part={part} />
      )}
    </>
  ),
  { activeLabel: () => ACTION }
);
