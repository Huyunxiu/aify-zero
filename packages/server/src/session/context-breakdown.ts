/**
 * The Context Breakdown of one session, derived from the record on read.
 *
 * Nothing here writes. The authoritative total comes from the active branch by
 * the shared Context Occupancy rule. The parts come from the newest assistant
 * Step Request that still has bodies, and from the active history projected
 * after its newest compaction checkpoint. A Fork reads the request of the
 * session that owns the step, so it works before it makes a step of its own.
 *
 * @module
 */

import {
  computeContextBreakdown,
  projectHistory,
  readStepRequestBodies,
} from "@workspace/agent";
import type {
  AgentToolSet,
  AgentTurn,
  ContextBreakdown,
  StepRequest,
} from "@workspace/agent-client";
import { contextUsedTokens } from "@workspace/agent-client";
import type { PluginViewModelContextEntry } from "@workspace/shared/plugin";

import type { MemoryAdapter } from "../memory/adapter";
import type { ServerRuntime } from "../runtime";

function renderLiveContext(
  entries: readonly PluginViewModelContextEntry[]
): string {
  if (entries.length === 0) {
    return "";
  }
  return [
    "## Live Plugin View Context",
    "",
    ...entries.flatMap((entry) => [
      `<plugin_view_context title="${entry.title.replaceAll('"', "&quot;")}" view="${entry.viewKey.replaceAll('"', "&quot;")}">`,
      entry.content,
      "</plugin_view_context>",
    ]),
  ].join("\n");
}

/** One assistant step that carries a readable request. */
type LocatedStep = {
  turn: AgentTurn<AgentToolSet>;
  request: StepRequest;
};

/**
 * The newest assistant step of the branch that reached the model.
 *
 * A compaction or title step is another job in the same turn, and an error
 * step bought no prompt. The walk skips both. It does not skip a step whose
 * bodies are gone: that step is the one the occupancy describes, so the caller
 * answers null instead of describing an older prompt that no longer fills the
 * window.
 * @param turns - the active branch, oldest first.
 * @returns the step, or undefined when the branch holds none.
 */
function latestRequestedStep(
  turns: readonly AgentTurn<AgentToolSet>[]
): LocatedStep | undefined {
  for (let turnIndex = turns.length - 1; turnIndex >= 0; turnIndex -= 1) {
    const turn = turns[turnIndex];
    if (turn === undefined || turn.type !== "assistant") {
      continue;
    }
    for (
      let stepIndex = turn.content.length - 1;
      stepIndex >= 0;
      stepIndex -= 1
    ) {
      const step = turn.content[stepIndex];
      if (
        step === undefined ||
        step.type !== "assistant" ||
        step.status === "error"
      ) {
        continue;
      }
      return { turn, request: step.request };
    }
  }

  return undefined;
}

/**
 * Read the Context Breakdown of one session.
 * @param runtime - the store and the data paths.
 * @param sessionId - the session whose branch is read.
 * @returns the breakdown, or null when the session is empty, the footprint is
 * zero, or the request bodies of the newest step cannot be read.
 */
export async function readSessionContextBreakdown(
  runtime: Pick<ServerRuntime, "store" | "paths"> & {
    readonly memoryAdapter?: Pick<MemoryAdapter, "getSessionSnapshotBreakdown">;
  },
  sessionId: string,
  modelContext?: Pick<ServerRuntime["pluginModelContext"], "list">
): Promise<ContextBreakdown | null> {
  const { paths, store } = runtime;
  const session = await store.getSessionById(sessionId);
  if (session === null) {
    return null;
  }

  const options: { activeStreamId?: string } =
    session.activeStreamId === null || session.activeStreamId === undefined
      ? {}
      : { activeStreamId: session.activeStreamId };
  const records = await store.getBranchTurns(sessionId, options);
  const turns = records.map((record) => record.content);
  const totalTokens = contextUsedTokens(turns);
  if (totalTokens <= 0) {
    return null;
  }

  const located = latestRequestedStep(turns);
  if (located === undefined) {
    return null;
  }

  // A Fork keeps no turns of its own: the step it inherited lives in the
  // source session, and its bodies sit in that session's directory.
  const ownerSessionId = await store.findTurnOwnerSessionId(
    sessionId,
    located.turn.id
  );
  const bodies = await readStepRequestBodies(
    paths.getSessionDir(ownerSessionId ?? sessionId),
    located.request
  );
  if (bodies === null) {
    return null;
  }

  const projected = await projectHistory(turns);
  const memoryBreakdown = runtime.memoryAdapter
    ? await runtime.memoryAdapter.getSessionSnapshotBreakdown(sessionId)
    : null;

  const persisted = bodies.sections.filter(
    (section) => section.id !== "plugin-view-context"
  );
  const live =
    modelContext === undefined
      ? ""
      : renderLiveContext(modelContext.list(sessionId));
  const liveSections =
    live === ""
      ? persisted
      : [...persisted, { id: "plugin-view-context", text: live }];
  return computeContextBreakdown({
    totalTokens,
    prompt: bodies.prompt,
    sections: liveSections,
    declaredToolsJson: bodies.declaredToolsJson,
    messages: projected.messages,
    hasCompactionSummary: projected.checkpoint !== undefined,
    ...(memoryBreakdown === null ? {} : { memoryBreakdown }),
  });
}
