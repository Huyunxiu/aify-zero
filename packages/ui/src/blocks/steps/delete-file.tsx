import type { ReactNode } from "react";

import { fileNameOfInput } from "../../lib/workspace-path";
import { ToolPanels } from "../transcript/tool-panels";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { StepIcon } from "./step-icon";
import { summarizeTool } from "./summary";
import type { StepPartOf } from "./types";
import { defineStepView } from "./view";

const ACTION = "Delete";

const deleteFileLabel = (part: StepPartOf<"tool-delete-file">): string => {
  const name = fileNameOfInput(part.input?.path);
  return name ? `${ACTION} ${name}` : `${ACTION} file`;
};

export const deleteFileSummary = (
  part: StepPartOf<"tool-delete-file">
): ReactNode | undefined =>
  summarizeTool(part, ({ metadata }) => {
    if (!metadata) {
      return;
    }

    return metadata.kind === "directory" ? "directory deleted" : "file deleted";
  });

/** A path a call removed, file or directory. */
export const DeleteFileStep = defineStepView<"tool-delete-file">(
  ({ part, status, duration, onRespond }) => (
    <StepShell
      approvalPart={part}
      body={
        <StepFrame
          detail={part.input?.path}
          duration={duration}
          status={status}
          summary={deleteFileSummary(part)}
          title={ACTION}
        >
          <ToolPanels part={part} />
        </StepFrame>
      }
      duration={duration}
      icon={<StepIcon name="delete" />}
      label={<StepLabel action={ACTION} detail={part.input?.path} />}
      onRespond={onRespond}
      status={status}
      summary={deleteFileSummary(part)}
    />
  ),
  { activeLabel: deleteFileLabel }
);
