import { FolderSearchIcon } from "@workspace/ui/icons";
import type { ReactNode } from "react";

import { ToolPanels } from "../transcript/tool-panels";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { summarizeTool } from "./summary";
import type { StepPartOf } from "./types";
import { defineStepView } from "./view";

const ACTION = "Glob";

export const globSummary = (
  part: StepPartOf<"tool-glob">
): ReactNode | undefined =>
  summarizeTool(part, ({ metadata }) => {
    // Same caveat as grep: `count` is capped by the limit.
    if (!metadata) {
      return;
    }
    if (metadata.count === 0) {
      return "no files";
    }
    return metadata.truncatedByBytes || metadata.truncatedByLines
      ? `${metadata.count}+ files`
      : `${metadata.count} files`;
  });

/** A path search: the pattern, and how many files matched. */
export const GlobStep = defineStepView<"tool-glob">(
  ({ part, status, duration, onRespond }) => (
    <StepShell
      approvalPart={part}
      body={
        <StepFrame
          detail={part.input?.pattern}
          duration={duration}
          status={status}
          summary={globSummary(part)}
          title={ACTION}
        >
          <ToolPanels part={part} />
        </StepFrame>
      }
      duration={duration}
      icon={<FolderSearchIcon />}
      label={<StepLabel action={ACTION} detail={part.input?.pattern} />}
      onRespond={onRespond}
      status={status}
      summary={globSummary(part)}
    />
  ),
  { activeLabel: () => ACTION }
);
