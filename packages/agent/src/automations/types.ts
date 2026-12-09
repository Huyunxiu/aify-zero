import type { RecurrenceRule } from "./recurrence";

/**
 * One firing of one Automation, as the scan loop reports it.
 *
 * It names the session that received the work, so the scanner wakes that session
 * after the transaction commits. A skipped firing is still reported: the store
 * moved `dueAt` forward, so the caller can broadcast a state change.
 */
export type FiredAutomation = {
  automationId: string;
  /** The session the firing wrote into; absent when the store skipped the run. */
  sessionId: string | null;
  /** The scheduled time this firing stands for. */
  dueAt: number;
  /** The instant the scan treated as now. */
  firedAt: number;
  /** Why no run started, when the store skipped this firing. */
  skipped: "previous-run-active" | null;
};

/** Counts of the scan loop, for its read-only state. */
export type AutomationCounts = {
  /** Enabled Automations: the rows the scan loop may fire. */
  enabled: number;
  /** All Automations, including the paused ones. */
  total: number;
};

/**
 * The store surface the scan loop needs.
 *
 * It is small on purpose: the loop only asks for the due rows, so everything else
 * about an Automation belongs to the API layer. The store owns the transaction
 * that writes the inbox item and moves `dueAt`; the loop wakes the sessions after
 * it commits (ADR 0012, ADR 0016).
 */
export interface AutomationStore {
  /**
   * Fire every enabled Automation that is due at `now`.
   *
   * One transaction covers the inbox item, the run session when one is needed,
   * and the new `dueAt`. A failure rolls all of it back, so no firing is lost and
   * none happens twice.
   */
  fireDueAutomations(now: number): Promise<FiredAutomation[]>;

  /** The counts the state reports. */
  automationCounts(): Promise<AutomationCounts>;
}

/** The read-only state of the scan loop. */
export type AutomationSchedulerState = {
  /** Scan interval in milliseconds. */
  intervalMs: number;
  /** Enabled Automations. */
  enabled: number;
  /** All Automations. */
  total: number;
  /** The last scan, or null before the first one. */
  lastScanAt: number | null;
  /** How many firings the last scan produced. */
  lastFired: number;
};

/** A roster row for one prompt-derived name; the caller owns the length rule. */
export type AutomationSummary = {
  id: string;
  name: string;
  prompt: string;
  enabled: boolean;
  dueAt: number;
  recurrence: RecurrenceRule;
};

/**
 * A refused Automation call.
 *
 * The message goes to the model as a tool error, so it says what was wrong and
 * what the model can do instead. The type is here so a test can tell a refusal
 * from a crash.
 */
export class AutomationToolsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AutomationToolsError";
  }
}
