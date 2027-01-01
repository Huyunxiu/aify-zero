import type { ReactNode } from "react";

import { ToolPanels } from "../transcript/tool-panels";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { StepIcon } from "./step-icon";
import { summarizeTool } from "./summary";
import type { StepPartOf } from "./types";
import { defineStepView } from "./view";

const ACTION = "Grep";

export const grepSummary = (
  part: StepPartOf<"tool-grep">
): ReactNode | undefined =>
  summarizeTool(part, ({ metadata }) => {
    // `matchCount` is the number of *rendered output lines*, not matches: it is
    // capped by the limit, and with `context > 0` a match contributes its
    // surrounding lines too. So the label says lines, and says so louder when a
    // cap was hit, because then the real number is only a lower bound.
    if (!metadata) {
      return;
    }
    if (metadata.matchCount === 0) {
      return "no matches";
    }
    const count =
      metadata.truncatedByBytes || metadata.truncatedByLines
        ? `${metadata.matchCount}+`
        : `${metadata.matchCount}`;
    return (part.input?.context ?? 0) > 0
      ? `${count} lines (with context)`
      : `${count} matching lines`;
  });

/** A content search: the pattern, and how many lines it found. */
export const GrepStep = defineStepView<"tool-grep">(
  ({ part, status, duration, onRespond }) => (
    <StepShell
      approvalPart={part}
      body={
        <StepFrame
          detail={part.input?.pattern}
          duration={duration}
          status={status}
          summary={grepSummary(part)}
          title={ACTION}
        >
          <ToolPanels part={part} />
        </StepFrame>
      }
      duration={duration}
      icon={<StepIcon name="grep" />}
      label={<StepLabel action={ACTION} detail={part.input?.pattern} />}
      onRespond={onRespond}
      status={status}
      summary={grepSummary(part)}
    />
  ),
  { activeLabel: () => ACTION }
);
