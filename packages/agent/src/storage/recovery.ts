import { holdsApprovedPendingCall } from "@workspace/agent-client";
import type { AgentTurn } from "@workspace/agent-client";
import { logger } from "@workspace/shared/logger";

import type { TurnRecord } from "./turn-record";
import type {
  OpenRun,
  SessionEndStatus,
  SessionRecord,
  StreamActivityOption,
} from "./types";

/** 崩溃收尾时写进 turn.error 的固定文案。 */
export const INTERRUPTED_TURN_ERROR =
  "The run stopped before this turn finished.";

/**
 * 启动恢复只需要这几项能力；`SQLiteStore` 和测试替身都实现它。
 *
 * `getBranchTurns` 故意不传 `activeStreamId`：恢复要看的是全部已经落库的
 * step，而不是“当前运行”的可见子集。
 */
export type RecoveryStore = {
  listInterruptedSessions(): Promise<SessionRecord[]>;
  /**
   * The sessions whose row can still hold an answer nobody has run.
   *
   * The answer sits on a step, and executing it takes the next run. A process that
   * died between the two leaves the row at `wait_review` or `error` with no stream
   * marker, and no crash record points at it, so startup has to look for it.
   */
  listSessionsHoldingAnAnswer(): Promise<SessionRecord[]>;
  /** The runs that started and have no `run.end`; each one is a crash. */
  listOpenRuns(sessionId: string): Promise<OpenRun[]>;
  getBranchTurns(sessionId: string): Promise<TurnRecord[]>;
  updateTurn(sessionId: string, id: string, turn: AgentTurn): Promise<number>;
  /** Record that the host closed the run. It does not write `run.end`. */
  appendRecovery(input: {
    sessionId: string;
    runId: string;
    reason: string;
    settledTurnIds: string[];
    at: number;
  }): Promise<void>;
  clearActiveStream(
    sessionId: string,
    streamId: string,
    status: SessionEndStatus,
    options: StreamActivityOption
  ): Promise<number>;
};

export type RecoveryOutcome = {
  sessionId: string;
  settledTurnId?: string;
};

/**
 * Settle the run that the last process left behind.
 *
 * At startup the in-memory stream registry is empty, so every `activeStreamId`
 * belongs to a process that exited. For each such session:
 *
 * - a run that started and never ended is a crash; the host records a
 *   `recovery` fact and deliberately writes no `run.end`, so the record keeps
 *   the evidence;
 * - a streaming turn becomes `error`, and its settled steps stay as they are;
 * - without a streaming turn, the session state follows the branch's end.
 *
 * A failure on one session is logged, not thrown, and its marker stays for the
 * next start. The step chain is never rewritten: it holds only snapshots that
 * reached `step.finish` (or a named later fact), so the model history stays
 * valid, and a step that a crash caught running has no snapshot by design.
 */
export async function recoverInterruptedRuns(
  store: RecoveryStore
): Promise<RecoveryOutcome[]> {
  const sessions = await store.listInterruptedSessions();
  const outcomes: RecoveryOutcome[] = [];

  for (const session of sessions) {
    const streamId = session.activeStreamId;
    if (!streamId) {
      continue;
    }

    try {
      const branch = await store.getBranchTurns(session.id);
      const settledTurnIds: string[] = [];
      // The turns this pass rewrote. The branch read above still holds the rows
      // as the dead process left them, so the session status must read the
      // decisions made here, not the stale branch.
      const rewritten = new Map<string, AgentTurn>();

      for (const turn of branch) {
        if (turn.content.status !== "streaming") {
          continue;
        }

        const lastStep = turn.content.content.at(-1);
        const completedAt =
          lastStep?.completedAt ??
          lastStep?.createdAt ??
          turn.content.createdAt;

        // A run the process killed between the answer and the call is not a
        // failure of the turn: the person allowed the call, and the next run is
        // what executes it. Settling the turn as `error` here would drop that
        // permission, so it goes back to waiting instead — the head turn stays
        // the one place that holds the pending call. A refusal is different: the
        // denial is the whole decision, and the turn ends as it would have.
        if (holdsApprovedPendingCall(turn.content)) {
          const waiting = {
            ...turn.content,
            status: "wait_review",
            completedAt,
          } as AgentTurn;

          await store.updateTurn(session.id, turn.id, waiting);
          rewritten.set(turn.id, waiting);
          continue;
        }

        const settled = {
          ...turn.content,
          status: "error",
          error: INTERRUPTED_TURN_ERROR,
          completedAt,
        } as AgentTurn;

        await store.updateTurn(session.id, turn.id, settled);
        rewritten.set(turn.id, settled);
        settledTurnIds.push(turn.id);
      }

      const openRuns = await store.listOpenRuns(session.id);
      for (const run of openRuns) {
        await store.appendRecovery({
          sessionId: session.id,
          runId: run.runId,
          reason: INTERRUPTED_TURN_ERROR,
          settledTurnIds,
          at: Date.now(),
        });
      }

      const status: SessionEndStatus =
        settledTurnIds.length > 0
          ? "error"
          : statusOfHead(branch, session.activeHeadId, rewritten);

      // Startup recovery settles the interruption of the last process, not an
      // activity that happens now: it must not push an old session to the top.
      await store.clearActiveStream(session.id, streamId, status, {
        recordActivity: false,
      });

      outcomes.push({
        sessionId: session.id,
        ...(settledTurnIds[0] ? { settledTurnId: settledTurnIds[0] } : {}),
      });
      logger.warn(
        `[recovery] settled interrupted session ${session.id}${
          settledTurnIds[0] ? ` at turn ${settledTurnIds[0]}` : ""
        }`
      );
    } catch (error) {
      logger.warn(
        `[recovery] failed to settle interrupted session ${session.id}`,
        error
      );
    }
  }

  return outcomes;
}

/**
 * 没有 streaming turn 时，按 branch 末尾推导会话状态。
 *
 * assistant 的终态直接映射；user turn 说明回复根本没开始，压缩 turn 不是模型
 * 回复（手工压缩原本也不该改写会话状态），两者都退回 `error` / `idle`。
 */
function statusOfHead(
  branch: TurnRecord[],
  activeHeadId: string | null,
  rewritten: ReadonlyMap<string, AgentTurn>
): SessionEndStatus {
  const head = activeHeadId
    ? branch.find((turn) => turn.id === activeHeadId)
    : branch.at(-1);

  if (!head) {
    return "error";
  }

  const content = rewritten.get(head.id) ?? head.content;
  if (content.type === "compaction") {
    return "idle";
  }
  if (content.type !== "assistant") {
    return "error";
  }

  const { status } = content;
  if (status === "done") {
    return "done";
  }
  if (status === "wait_review") {
    return "wait_review";
  }
  if (status === "interrupted") {
    return "interrupted";
  }
  if (status === "aborted") {
    return "canceled";
  }

  return "error";
}
