import { MarkdownStep } from "./markdown-step";
import { StepIcon } from "./step-icon";
import { defineStepView } from "./view";

const ACTION = "Note";

/**
 * A note the model wrote on its way to the answer.
 *
 * It is a step of the chain, not the turn's answer: the answer is the last text
 * of the turn, drawn below the chain.
 */
export const NoteStep = defineStepView<"text">(
  ({ part, status, duration }) => (
    <MarkdownStep
      action={ACTION}
      duration={duration}
      icon={<StepIcon name="note" />}
      part={part}
      status={status}
    />
  ),
  {
    isVisible: (part) => part.text.trim().length > 0,
    activeLabel: (part) =>
      part.text.trim().length > 0 ? "Writing" : undefined,
  }
);
