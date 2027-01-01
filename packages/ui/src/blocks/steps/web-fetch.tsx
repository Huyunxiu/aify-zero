import type { ReactNode } from "react";

import { ToolPanels } from "../transcript/tool-panels";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { StepIcon } from "./step-icon";
import { summarizeTool } from "./summary";
import type { StepPartOf } from "./types";
import { defineStepView } from "./view";

const ACTION = "Fetch";

export const webFetchSummary = (
  part: StepPartOf<"tool-web-fetch">
): ReactNode | undefined =>
  summarizeTool(part, ({ metadata }) => {
    if (!metadata) {
      return;
    }

    const label = metadata.title || metadata.url;
    return metadata.truncated ? `${label} (truncated)` : label;
  });

/** A page the model fetched: the URL it asked for, and what the page calls itself. */
export const WebFetchStep = defineStepView<"tool-web-fetch">(
  ({ part, status, duration, onRespond }) => (
    <StepShell
      approvalPart={part}
      body={
        <StepFrame
          detail={part.input?.url}
          duration={duration}
          status={status}
          summary={webFetchSummary(part)}
          title={ACTION}
        >
          <ToolPanels part={part} />
        </StepFrame>
      }
      duration={duration}
      icon={<StepIcon name="fetch" />}
      label={<StepLabel action={ACTION} detail={part.input?.url} />}
      onRespond={onRespond}
      status={status}
      summary={webFetchSummary(part)}
    />
  ),
  { activeLabel: () => ACTION }
);
