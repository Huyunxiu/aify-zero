import { SparklesIcon } from "@workspace/ui/icons";
import type { ReactNode } from "react";

import { ToolPanels } from "../transcript/tool-panels";
import { MarkdownBody } from "./markdown-body";
import { summarizeFileRead } from "./read-file";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { summarizeTool } from "./summary";
import type { StepPartOf } from "./types";
import { defineStepView } from "./view";

const ACTION = "Load skill";

export const loadSkillSummary = (
  part: StepPartOf<"tool-load-skill">
): ReactNode | undefined =>
  summarizeTool(
    part,
    (output) => part.input?.skill ?? summarizeFileRead(output.metadata)
  );

/**
 * A skill the model loaded into context.
 *
 * Its answer is the skill's own prose, so it is drawn as Markdown rather than
 * as a code block.
 */
export const LoadSkillStep = defineStepView<"tool-load-skill">(
  ({ part, status, duration, onRespond }) => (
    <StepShell
      approvalPart={part}
      body={
        <StepFrame
          detail={part.input?.skill}
          duration={duration}
          status={status}
          summary={loadSkillSummary(part)}
          title={ACTION}
        >
          <ToolPanels
            part={part}
            renderOutput={(text) => <MarkdownBody text={text} />}
          />
        </StepFrame>
      }
      duration={duration}
      icon={<SparklesIcon />}
      label={<StepLabel action={ACTION} detail={part.input?.skill} />}
      onRespond={onRespond}
      status={status}
      summary={loadSkillSummary(part)}
    />
  ),
  { activeLabel: () => ACTION }
);
