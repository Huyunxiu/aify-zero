import type { ReactNode } from "react";

import type {
  StepPart,
  StepPartOf,
  StepViewComponent,
  StepViewProps,
} from "./types";

/** Adds the active-label and visibility judgments to a step view at definition time. */
export const defineStepView = <TYPE extends StepPart["type"]>(
  view: (props: StepViewProps<TYPE>) => ReactNode,
  judgments: {
    activeLabel?: (part: StepPartOf<TYPE>) => string | undefined;
    isVisible?: (part: StepPartOf<TYPE>) => boolean;
  } = {}
): StepViewComponent<TYPE> => Object.assign(view, judgments);
