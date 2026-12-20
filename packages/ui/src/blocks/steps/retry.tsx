import { RotateCwIcon } from "@workspace/ui/icons";

import { RenderedSection } from "../tool-panels";
import { MarkdownBody } from "./markdown-body";
import { StepFrame, StepLabel, StepShell } from "./shell";
import type { StepViewProps } from "./types";

/**
 * A retry that already happened, drawn where it happened: a failed step leaves
 * no record of its own, so this row is the explanation for the wait that
 * followed it.
 */
export const RetryStep = ({
  part,
  status,
  duration,
}: StepViewProps<"retry">) => (
  <StepShell
    body={
      <StepFrame
        detail={`${part.index}/${part.maxRetries}`}
        duration={duration}
        status={status}
        title="Retry"
      >
        <RenderedSection label="Reason">
          <MarkdownBody text={part.reason} />
        </RenderedSection>
      </StepFrame>
    }
    duration={duration}
    icon={<RotateCwIcon />}
    label={
      <StepLabel action="Retry" detail={`${part.index}/${part.maxRetries}`} />
    }
    status={status}
    summary={part.reason || undefined}
  />
);
