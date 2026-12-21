import { LayersIcon } from "@workspace/ui/icons";
import { useTranslation } from "react-i18next";

import { i18n } from "../../i18n";
import { ToolPanels } from "../tool-panels";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { finishedOutput, pendingSummary } from "./summary";
import type { StepPartOf } from "./types";
import { defineStepView } from "./view";

const activeLabel = (part: StepPartOf<"tool-present-artifact">): string => {
  const detail = part.input?.title ?? part.input?.key;
  const action = i18n.t("artifacts.stepAction");
  return detail ? `${action} ${detail}` : i18n.t("artifacts.stepTitle");
};

/** Step chain row for `present-artifact`. */
export const PresentArtifactStep = defineStepView<"tool-present-artifact">(
  ({ part, status, duration, onRespond }) => {
    const { t } = useTranslation();
    const output = finishedOutput(part);
    const artifact = output?.metadata?.artifact;
    const detail = part.input?.title ?? part.input?.key;
    const summary =
      artifact !== undefined
        ? `v${artifact.revisionNumber} · ${t(`artifacts.kinds.${artifact.kind}`)}`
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
            title={t("artifacts.stepTitle")}
          >
            <ToolPanels part={part} />
          </StepFrame>
        }
        duration={duration}
        icon={<LayersIcon />}
        label={<StepLabel action={t("artifacts.stepAction")} detail={detail} />}
        onRespond={onRespond}
        status={status}
        summary={summary}
      />
    );
  },
  { activeLabel }
);
