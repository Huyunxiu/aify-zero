import { MarkdownStep } from "./markdown-step";
import { StepIcon } from "./step-icon";
import { defineStepView } from "./view";

const ACTION = "Reasoning";

/** What the model thought before it acted. */
export const ReasoningStep = defineStepView<"reasoning">(
  ({ part, status, duration }) => (
    <MarkdownStep
      action={ACTION}
      duration={duration}
      icon={<StepIcon name="reasoning" />}
      part={part}
      status={status}
    />
  ),
  { activeLabel: () => "Thinking" }
);
