import type {
  ApprovalPolicy,
  HookSessionStartPayload,
  SessionEventRecord,
} from "@workspace/agent-client";

import type { AgentContext } from "../agent-context";
import type { HookContext, HooksManager } from "../hooks-manager";
import type { AgentStore } from "../storage";

const SESSION_EVENT_PAGE_LIMIT = 500;

async function findLatestSessionStartEvent(
  store: AgentStore,
  sessionId: string,
  epochKey: string
): Promise<SessionEventRecord | undefined> {
  if (typeof store.listSessionEvents !== "function") {
    return undefined;
  }

  let afterSeq: number | undefined;
  let match: SessionEventRecord | undefined;

  for (;;) {
    const page = await store.listSessionEvents({
      sessionId,
      ...(afterSeq === undefined ? {} : { afterSeq }),
      limit: SESSION_EVENT_PAGE_LIMIT,
    });

    for (const record of page) {
      if (record.type !== "hook.session-start") {
        continue;
      }
      const payload = record.payload as Partial<HookSessionStartPayload> | null;
      if ((payload?.epochKey ?? "") === epochKey) {
        match = record;
      }
    }

    if (page.length < SESSION_EVENT_PAGE_LIMIT) {
      break;
    }
    const lastSeq = page.at(-1)?.seq;
    if (
      lastSeq === undefined ||
      (afterSeq !== undefined && lastSeq <= afterSeq)
    ) {
      break;
    }
    afterSeq = lastSeq;
  }

  return match;
}

/**
 * Resolves the frozen `SessionStart` Plugin Hook context for one compaction
 * epoch from the Session Event Log, running `session_start` hooks and recording
 * the frozen result once when absent.
 */
export async function resolveFrozenSessionStartContext(input: {
  readonly store: AgentStore;
  readonly hooks: HooksManager;
  readonly context: AgentContext;
  readonly extensionApi: HookContext;
  readonly sessionId: string;
  readonly approvalPolicy: ApprovalPolicy;
  readonly epochKey: string;
}): Promise<string | undefined> {
  const existing = await findLatestSessionStartEvent(
    input.store,
    input.sessionId,
    input.epochKey
  );
  if (existing) {
    const payload = existing.payload as Partial<HookSessionStartPayload> | null;
    return typeof payload?.context === "string" && payload.context.length > 0
      ? payload.context
      : undefined;
  }

  if (!input.hooks.hasListeners("session_start")) {
    return undefined;
  }

  const startResults = await input.hooks.emitAsyncHooks(
    "session_start",
    {
      sessionId: input.sessionId,
      sessionKind: input.context.sessionKind,
      approvalPolicy: input.approvalPolicy,
      projectDir: input.context.primaryProjectDir,
      isPostCompaction: input.epochKey.length > 0,
    },
    input.extensionApi
  );
  const frozenContext = startResults
    .map((item) => item.additionalContext)
    .filter((text): text is string => text !== undefined && text !== "")
    .join("\n\n");

  if (typeof input.store.appendSessionEvent === "function") {
    await input.store.appendSessionEvent({
      sessionId: input.sessionId,
      event: {
        type: "hook.session-start",
        at: Date.now(),
        payload: {
          context: frozenContext,
          epochKey: input.epochKey,
        } satisfies HookSessionStartPayload,
      },
    });
  }

  return frozenContext || undefined;
}
