import { AUTOMATION_STEP_SOURCE } from "@workspace/agent-client";
import type { AgentUserTurn } from "@workspace/agent-client";

import { formatAge } from "../timers/notice";
import { generateStepId, generateTurnId } from "../utils/id-util";
import { renderRecurrence } from "./recurrence";
import type { RecurrenceRule } from "./recurrence";

/**
 * One firing of one Automation, as its inbox turn needs it.
 *
 * The store fills this in the transaction that lands the item, so the text names
 * the rule, the next time, and a real lateness — not a value the reader has to
 * infer from timestamps.
 */
export type AutomationFiring = {
  automationId: string;
  /** The name a person reads; the store falls back to the prompt. */
  name: string;
  prompt: string;
  recurrence: RecurrenceRule;
  /** The scheduled time of this firing. */
  dueAt: number;
  /** The instant the scan treated as now. */
  firedAt: number;
  /** The next scheduled time, already advanced past `firedAt`. */
  nextDueAt: number;
};

/**
 * A lateness worth saying out loud: a scan interval is noise, a sleep is not.
 *
 * The notice only mentions lateness when the app was probably not running. The
 * normal few seconds are not information for the model.
 */
const LATE_AFTER_MS = 5 * 60_000;

/**
 * The notice body of one Automation firing.
 *
 * The body says what it is, because the model reads text and not a `source`
 * field: an Automation run must not look like a person's message.
 * @param firing - The firing the store landed.
 * @returns The text the run reads.
 */
export const composeAutomationText = (firing: AutomationFiring): string => {
  const lateMs = firing.firedAt - firing.dueAt;
  const parts = [
    `automation "${firing.name}" fired (${renderRecurrence(firing.recurrence)}).`,
    `Next: in ${formatAge(firing.nextDueAt - firing.firedAt)}.`,
    lateMs > LATE_AFTER_MS
      ? `It was due ${formatAge(lateMs)} ago, so the app was closed or asleep. This is one catch-up run.`
      : "",
    `Task: ${firing.prompt.trim()}`,
    "Finish this task, then stop.",
  ];

  return parts.filter((part) => part !== "").join(" ");
};

/**
 * The inbox turn of one Automation firing.
 *
 * It has the shape of a user turn, like a notice: the model needs no second
 * message shape. The step carries `AUTOMATION_STEP_SOURCE`, so the interface and
 * the steering rules know it is not the Operator speaking.
 * @param firing - The firing the store landed.
 * @returns The turn written into the inbox.
 */
export const composeAutomationTurn = (
  firing: AutomationFiring
): AgentUserTurn => {
  const text = composeAutomationText(firing);

  return {
    id: generateTurnId(),
    type: "user",
    createdAt: firing.firedAt,
    status: "done",
    content: [
      {
        id: generateStepId(),
        type: "user",
        createdAt: firing.firedAt,
        status: "done",
        source: AUTOMATION_STEP_SOURCE,
        content: [{ type: "text", text, createdAt: firing.firedAt }],
      },
    ],
  };
};
