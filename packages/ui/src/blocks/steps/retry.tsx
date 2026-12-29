import { RotateCwIcon } from "@workspace/ui/icons";

import { RenderedSection } from "../transcript/tool-panels";
import { MarkdownBody } from "./markdown-body";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { defineStepView } from "./view";

const ACTION = "Retry";

/**
 * A retry that already happened, drawn where it happened: a failed step leaves
 * no record of its own, so this row is the explanation for the wait that
 * followed it.
 */
export const RetryStep = defineStepView<"retry">(
  ({ part, status, duration }) => (
    <StepShell
      body={
        <StepFrame
          detail={`${part.index}/${part.maxRetries}`}
          duration={duration}
          status={status}
          title={ACTION}
        >
          <RenderedSection label="Reason">
            <MarkdownBody text={part.reason} />
          </RenderedSection>
        </StepFrame>
      }
      duration={duration}
      icon={<RotateCwIcon />}
      label={
        <StepLabel
          action={ACTION}
          detail={`${part.index}/${part.maxRetries}`}
        />
      }
      status={status}
      summary={part.reason || undefined}
    />
  ),
  { activeLabel: () => "Retrying" }
);
