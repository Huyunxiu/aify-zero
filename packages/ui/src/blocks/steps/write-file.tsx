import { FilePlusIcon } from "@workspace/ui/icons";
import type { ReactNode } from "react";

import { fileNameOfInput } from "../../lib/workspace-path";
import { ToolPanels } from "../transcript/tool-panels";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { summarizeTool } from "./summary";
import type { StepPartOf } from "./types";
import { defineStepView } from "./view";

const ACTION = "Create";

const writeFileLabel = (part: StepPartOf<"tool-write-file">): string => {
  const name = fileNameOfInput(part.input?.path);
  return name ? `${ACTION} ${name}` : `${ACTION} file`;
};

export const writeFileSummary = (
  part: StepPartOf<"tool-write-file">
): ReactNode | undefined =>
  summarizeTool(part, ({ metadata }) => {
    if (!metadata) {
      return;
    }

    const action = metadata.created ? "created" : "updated";
    return metadata.lines > 0 ? `${action} · ${metadata.lines} lines` : action;
  });

/** A file a call created or rewrote in full. */
export const WriteFileStep = defineStepView<"tool-write-file">(
  ({ part, status, duration, onRespond }) => (
    <StepShell
      approvalPart={part}
      body={
        <StepFrame
          detail={part.input?.path}
          duration={duration}
          status={status}
          summary={writeFileSummary(part)}
          title={ACTION}
        >
          <ToolPanels part={part} />
        </StepFrame>
      }
      duration={duration}
      icon={<FilePlusIcon />}
      label={<StepLabel action={ACTION} detail={part.input?.path} />}
      onRespond={onRespond}
      status={status}
      summary={writeFileSummary(part)}
    />
  ),
  { activeLabel: writeFileLabel }
);
