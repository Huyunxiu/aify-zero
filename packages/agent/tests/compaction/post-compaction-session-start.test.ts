import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SessionEventRecord } from "@workspace/agent-client";
import { createFakeSandbox } from "@workspace/sandbox";
import { afterEach, describe, expect, test } from "vitest";

import { AgentContext } from "../../src/agent-context.js";
import { AgentSession } from "../../src/agent-session.js";
import { resolvePolicy } from "../../src/compaction/policy.js";
import type { ResolvedCompactionPolicy } from "../../src/compaction/types.js";
import type { HookContext } from "../../src/hooks-manager.js";
import { HooksManager } from "../../src/hooks-manager.js";
import { CompactionController } from "../../src/kernel/compaction-controller.js";
import { resolveFrozenSessionStartContext } from "../../src/kernel/session-start-hook.js";
import type { TranscriptJournal } from "../../src/kernel/transcript-journal.js";
import type { AgentStore } from "../../src/storage/index.js";
import { testModel } from "../helpers/model-target.js";
import { asTurns, assistantStep, assistantTurn, userTurn } from "./fixtures.js";

const tempDirs: string[] = [];

async function makeTempSessionDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "aify-post-compaction-start-"));
  tempDirs.push(dir);
  return dir;
}

const policy = (): ResolvedCompactionPolicy => ({
  ...resolvePolicy({ contextWindow: 128_000 }),
  thresholdTokens: 1,
  keepRecentTokens: 1,
  minSummarizeTokens: 1,
  pruneToolResults: false,
});

describe("post-compaction SessionStart from CompactionController.maybeCompact", () => {
  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  test("runs a real SessionStart hook once for the new epoch, freezes it, and inserts it after the checkpoint", async () => {
    const sessionDir = await makeTempSessionDir();
    const longText = "x".repeat(20_000);
    const turns = asTurns(
      userTurn("u1", longText),
      assistantTurn("a1", [assistantStep("s1", { text: longText })]),
      userTurn("u2", "keep this message")
    );

    const session = new AgentSession({ turns: [] });
    await session.loadTurns({ turns });

    const events: SessionEventRecord[] = [];
    const store = {
      listSessionEvents: ({
        afterSeq = 0,
        limit = 500,
      }: {
        sessionId: string;
        afterSeq?: number;
        limit?: number;
      }) =>
        Promise.resolve(
          events.filter((item) => item.seq > afterSeq).slice(0, limit)
        ),
      appendSessionEvent: ({
        sessionId,
        event,
      }: {
        sessionId: string;
        event: { type: string; payload: unknown };
      }) => {
        const seq = events.length + 1;
        events.push({
          id: seq,
          sessionId,
          seq,
          type: event.type,
          v: 1,
          at: Date.now(),
          payload: event.payload,
        });
        return Promise.resolve(seq);
      },
    } as unknown as AgentStore;

    const hooks = new HooksManager();
    const starts: boolean[] = [];
    hooks.on("session_start", (event) => {
      starts.push(event.isPostCompaction);
      return { additionalContext: "post-compaction-session-start" };
    });

    const context = new AgentContext({
      sessionId: "sess-post-compaction",
      projectDirs: [sessionDir],
      sessionDir,
      model: testModel(),
      sandbox: createFakeSandbox({ cwd: sessionDir }),
      compaction: policy(),
      summarize: () =>
        Promise.resolve({ text: "short summary", finishReason: "stop" }),
    });
    const extensionApi: HookContext = {};
    const sessionId = "sess-post-compaction";
    const controller = new CompactionController({
      store,
      session,
      context,
      hooks,
      extensionApi,
      strategy: () => undefined,
      journal: {
        persistStep: () => Promise.resolve(),
      } as unknown as TranscriptJournal,
      instructions: () => "",
      approvalPolicy: () => "edit",
      resolveSessionStartContext: (epochKey) =>
        resolveFrozenSessionStartContext({
          store,
          hooks,
          context,
          extensionApi,
          sessionId,
          approvalPolicy: "edit",
          epochKey,
        }),
    });

    const compacted = await controller.maybeCompact({
      trigger: "pressure",
      mode: "before-turn",
    });

    const { checkpoint } = session.projected;
    const epochKey =
      checkpoint === undefined ? "" : String(checkpoint.createdAt);

    expect({
      compacted,
      starts,
      recordedStarts: events
        .filter((item) => item.type === "hook.session-start")
        .map((item) => item.payload),
      epochKey,
      roles: session.modelMessages.map((message) => message.role),
      checkpoint: JSON.stringify(session.modelMessages[0]),
      context: JSON.stringify(session.modelMessages[1]),
      retained: JSON.stringify(session.modelMessages[2]),
    }).toStrictEqual({
      compacted: true,
      starts: [true],
      recordedStarts: [
        {
          context: "post-compaction-session-start",
          epochKey,
        },
      ],
      epochKey: expect.stringMatching(/^\d+$/),
      roles: ["user", "user", "user"],
      checkpoint: expect.stringContaining("<compacted-summary>"),
      context: expect.stringContaining("post-compaction-session-start"),
      retained: expect.stringContaining("keep this message"),
    });

    const replay = await resolveFrozenSessionStartContext({
      store,
      hooks,
      context,
      extensionApi,
      sessionId,
      approvalPolicy: "edit",
      epochKey,
    });

    expect({
      replay,
      startsAfterReplay: starts.length,
      startEventsAfterReplay: events.filter(
        (item) => item.type === "hook.session-start"
      ).length,
    }).toStrictEqual({
      replay: "post-compaction-session-start",
      startsAfterReplay: 1,
      startEventsAfterReplay: 1,
    });
  });
});
