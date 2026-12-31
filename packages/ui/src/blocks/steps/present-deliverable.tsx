import { useTranslation } from "react-i18next";

import { i18n } from "../../i18n";
import { ToolPanels } from "../transcript/tool-panels";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { StepIcon } from "./step-icon";
import { finishedOutput, pendingSummary } from "./summary";
import type { StepPartOf } from "./types";
import { defineStepView } from "./view";

const activeLabel = (part: StepPartOf<"tool-present-deliverable">): string => {
  const detail = part.input?.title ?? part.input?.key;
  const action = i18n.t("outputs.stepAction");
  return detail ? `${action} ${detail}` : i18n.t("outputs.stepTitle");
};

/** Step chain row for `present-deliverable`. */
export const PresentDeliverableStep =
  defineStepView<"tool-present-deliverable">(
    ({ part, status, duration, onRespond }) => {
      const { t } = useTranslation();
      const output = finishedOutput(part);
      const deliverable = output?.metadata?.deliverable;
      const detail = part.input?.title ?? part.input?.key;
      const summary =
        deliverable !== undefined
          ? `v${deliverable.revisionNumber} · ${t(`outputs.kinds.${deliverable.kind}`)}`
          : pendingSummary(part);

      return (
        <StepShell
          approvalPart={part}
          body={
            <StepFrame
              detail={detail}
              duration={duration}
              status={status}
              summary={summary}
              title={t("outputs.stepTitle")}
            >
              <ToolPanels part={part} />
            </StepFrame>
          }
          duration={duration}
          icon={<StepIcon name="deliverable" />}
          label={<StepLabel action={t("outputs.stepAction")} detail={detail} />}
          onRespond={onRespond}
          status={status}
          summary={summary}
        />
      );
    },
    { activeLabel }
  );
