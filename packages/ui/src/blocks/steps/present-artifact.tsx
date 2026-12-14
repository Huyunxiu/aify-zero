import { LayersIcon } from "lucide-react";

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
  const output = finishedOutput(part);
  const artifact = output?.metadata?.artifact;
  const detail = part.input?.title ?? part.input?.key;
  const summary =
    artifact !== undefined
      ? `v${artifact.revisionNumber} · ${artifact.kind}`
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
          title="Present artifact"
        >
          <ToolPanels onRespond={onRespond} part={part} />
        </StepFrame>
      }
      duration={duration}
      icon={<LayersIcon />}
      label={<StepLabel action="Present" detail={detail} />}
      onRespond={onRespond}
      status={status}
      summary={summary}
    />
  );
};
