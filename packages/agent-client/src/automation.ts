import type { ModelRef } from "@workspace/shared/model";

import type { ApprovalPolicy } from "./approval-policy";
import type { SessionStatus } from "./transcript";

/**
 * How an Automation writes its runs.
 *
 * `merged` reuses one session for every firing, so the runs share context.
 * `isolated` starts a clean session per firing, so no run reads another one.
 */
export const AUTOMATION_OUTPUT_MODES = ["merged", "isolated"] as const;

export type AutomationOutputMode = (typeof AUTOMATION_OUTPUT_MODES)[number];

/** A new Automation shares one session until the Operator says otherwise. */
export const DEFAULT_AUTOMATION_OUTPUT_MODE: AutomationOutputMode = "merged";

/** The most characters a prompt may hold; it is the whole instruction of a run. */
export const AUTOMATION_PROMPT_MAX_LENGTH = 4000;

/** The most characters a name may hold; an empty name falls back to the prompt. */
export const AUTOMATION_NAME_MAX_LENGTH = 80;

/**
 * A stored recurrence rule.
 *
 * A calendar rule carries the IANA time zone it was written with: the rule keeps
 * a copy, and that copy does not follow the setting (ADR 0018, ADR 0031).
 */
export type RecurrenceRule =
  | { type: "daily"; at: string; timeZone: string }
  | { type: "weekly"; at: string; weekdays: number[]; timeZone: string }
  | { type: "interval"; everySeconds: number };

/**
 * The rule a caller writes.
 *
 * A calendar rule may omit the time zone: the store freezes the user's setting
 * into it at write time, so the caller never has to know the setting.
 */
export type RecurrenceDraft =
  | { type: "daily"; at: string; timeZone?: string }
  | { type: "weekly"; at: string; weekdays: number[]; timeZone?: string }
  | { type: "interval"; everySeconds: number };

/**
 * One recurring task, owned by a Bot.
 *
 * It is not bound to a chat session: deleting the session that created it leaves
 * it in place. Each firing runs in an `automation` session, and the folder of
 * those sessions is what the sidebar shows.
 */
export type Automation = {
  id: string;
  /** The Operator's name; null falls back to a name derived from the prompt. */
  name: string | null;
  prompt: string;
  botId: string;
  projectId: string | null;
  /** The model of the run; null uses the Bot default. */
  model: ModelRef | null;
  modelEffort: string | null;
  approvalPolicy: ApprovalPolicy;
  outputMode: AutomationOutputMode;
  recurrence: RecurrenceRule;
  enabled: boolean;
  /** The next scheduled firing; a `Run Now` does not move it. */
  dueAt: number;
  /** The merged session a `merged` Automation currently writes into. */
  mergedSessionId: string | null;
  /** The chat session it was created from; provenance only. */
  sourceSessionId: string | null;
  createdAt: number;
  updatedAt: number;
};

/** One run session of an Automation, as a folder row shows it. */
export type AutomationSessionSummary = {
  id: string;
  title: string;
  status: SessionStatus;
  createdAt: number;
  /** The Session `Last Activity`: what the folder sorts on. */
  lastActivity: number;
};

/** One Automation that has at least one run session, with its folder summary. */
export type AutomationFolder = {
  automation: Automation;
  sessionCount: number;
  lastActivity: number;
  /** The runs that wait for a decision; the badge shows this first. */
  waitReview: number;
  /** The settled runs that nobody read yet. */
  unread: number;
};

/** What the sidebar `Automations` button shows. */
export type AutomationBadge = {
  waitReview: number;
  unread: number;
};
