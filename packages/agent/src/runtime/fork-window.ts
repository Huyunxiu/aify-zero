import {
  isAgentToolPart,
  JOB_NOTICE_INBOX_KIND,
  SUBAGENT_NOTICE_INBOX_KIND,
} from "@workspace/agent-client";

import type { TurnRecord } from "../storage";

/** The ref of one async unit, as its start and its report both name it. */
const subagentRef = (sessionId: string) => `subagent:${sessionId}`;
const jobRef = (jobId: string) => `job:${jobId}`;

/**
 * The units a turn starts.
 *
 * A start names the unit in its tool result: a subagent by the session it runs
 * in, a background job by its id.
 */
function startsIn(turn: TurnRecord): string[] {
  const refs: string[] = [];
  for (const step of turn.content.content) {
    for (const part of step.content) {
      if (!isAgentToolPart(part) || part.state !== "output-available") {
        continue;
      }
      const output = part.output as
        | { metadata?: { sessionId?: unknown; jobId?: unknown } }
        | undefined;
      const metadata = output?.metadata;
      if (typeof metadata?.sessionId === "string") {
        refs.push(subagentRef(metadata.sessionId));
      }
      if (typeof metadata?.jobId === "string") {
        refs.push(jobRef(metadata.jobId));
      }
    }
  }

  return refs;
}

/**
 * The units a turn reports.
 *
 * A report is an inbox item that a run took into the branch. The store copies
 * the item's key onto the turn, and the key names the unit.
 */
function reportsIn(turn: TurnRecord): string[] {
  const key = (turn.metadata as { noticeRef?: unknown } | null)?.noticeRef;
  if (typeof key !== "string") {
    return [];
  }

  const [kind, id] = key.split(":");
  if (id === undefined) {
    return [];
  }
  if (kind === SUBAGENT_NOTICE_INBOX_KIND) {
    return [subagentRef(id)];
  }
  if (kind === JOB_NOTICE_INBOX_KIND) {
    return [jobRef(id)];
  }

  return [];
}

/**
 * Whether this branch starts a unit whose report is not on it.
 *
 * A fork that ends here keeps a promise it cannot keep: the report goes to the
 * session that started the unit, and this branch never sees it.
 */
export function cutsPendingWork(turns: readonly TurnRecord[]): boolean {
  const started = new Set<string>();
  const reported = new Set<string>();
  for (const turn of turns) {
    for (const ref of startsIn(turn)) {
      started.add(ref);
    }
    for (const ref of reportsIn(turn)) {
      reported.add(ref);
    }
  }

  for (const ref of started) {
    if (!reported.has(ref)) {
      return true;
    }
  }

  return false;
}
