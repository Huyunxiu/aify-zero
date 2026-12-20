/** Refused before it started: the parent already runs its limit of subagents. */
export class SubagentLimitReachedError extends Error {
  readonly limit: number;

  constructor(limit: number) {
    super(
      `subagent limit reached (${limit} running); wait for one to finish or stop one`
    );
    this.name = "SubagentLimitReachedError";
    this.limit = limit;
  }
}

/** The caller named a subagent name or child session that this session does not hold. */
export class SubagentNotFoundError extends Error {
  constructor(target: string, parentSessionId?: string) {
    super(
      parentSessionId === undefined
        ? `No subagent named "${target}".`
        : `No subagent session "${target}" in session "${parentSessionId}".`
    );
    this.name = "SubagentNotFoundError";
  }
}

/** The caller named a custom Bot that this session may not start any more.
 *
 * A Bot is revoked when a person removes it from the policy or deletes it. A
 * finished transcript keeps its rows; only the next message is refused.
 */
export class SubagentUnavailableError extends Error {
  constructor(botId: string) {
    super(
      `The custom Bot "${botId}" is not available to this session: it was deleted, or the Bot's delegation policy no longer allows it.`
    );
    this.name = "SubagentUnavailableError";
  }
}

/** The caller named a held call that this child no longer waits on. */
export class SubagentApprovalNotFoundError extends Error {
  constructor(approvalId: string, childSessionId: string) {
    super(
      `No held call "${approvalId}" waits in subagent session "${childSessionId}".`
    );
    this.name = "SubagentApprovalNotFoundError";
  }
}

/**
 * A child run cannot continue because its parent session gives no host.
 *
 * A child that outlives its parent run is assembled again from the parent
 * session's latest configuration. A host that never ran a turn has nothing to
 * assemble, and its children cannot be continued at all.
 */
export class SubagentHostUnavailableError extends Error {
  constructor(parentSessionId: string) {
    super(
      `Session "${parentSessionId}" holds no host configuration to continue its subagent.`
    );
    this.name = "SubagentHostUnavailableError";
  }
}
