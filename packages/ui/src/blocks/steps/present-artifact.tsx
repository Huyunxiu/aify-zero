import { LayersIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ToolPanels } from "../tool-panels";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { finishedOutput, pendingSummary } from "./summary";
import type { StepViewProps } from "./types";

/** Step chain row for `present-artifact`. */
export const PresentArtifactStep = ({
  part,
  status,
  duration,
  onRespond,
}: StepViewProps<"tool-present-artifact">) => {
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
          <ToolPanels onRespond={onRespond} part={part} />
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
};
