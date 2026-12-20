import { BrainIcon } from "@workspace/ui/icons";

import { MarkdownStep } from "./markdown-step";
import { defineStepView } from "./view";

const ACTION = "Reasoning";

/** What the model thought before it acted. */
export const ReasoningStep = defineStepView<"reasoning">(
  ({ part, status, duration }) => (
    <MarkdownStep
      action={ACTION}
      duration={duration}
      icon={<BrainIcon />}
      part={part}
      status={status}
    />
  ),
  { activeLabel: () => "Thinking" }
);
