import type { AgentStreamEvent, AgentTurn } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import { AgentContext } from "../../src/agent-context.js";
import { AgentSession } from "../../src/agent-session.js";
import { Agent, NothingToCompactError } from "../../src/agents.js";
import { resolvePolicy } from "../../src/compaction/policy.js";
import type {
  ResolvedCompactionPolicy,
  SummarizeFn,
} from "../../src/compaction/types.js";
import type { AgentStore, TurnWrite } from "../../src/storage/index.js";
import type { AgentToolSet } from "../../src/types.js";
import { testModel, testResolveModel } from "../helpers/model-target.js";
import { testSandbox } from "../helpers/sandbox.js";
import { asTurns, assistantStep, assistantTurn, userTurn } from "./fixtures.js";

const longText = "x".repeat(20_000);

/** 一段值得压缩的历史：两个大 turn，外加一条要原文保留的最新用户请求。 */
const compactableTurns = (): AgentTurn<AgentToolSet>[] =>
  asTurns(
    userTurn("u1", longText),
    assistantTurn("a1", [assistantStep("s1", { text: longText })]),
    userTurn("u2", "keep me")
  );

/** 只实现压缩路径用到的写入。 */
class FakeStore {
  readonly inserted: TurnWrite[] = [];

  saveTurn(turn: TurnWrite): Promise<number> {
    this.inserted.push(turn);
    return Promise.resolve(1);
  }
}

const asStore = (store: FakeStore): AgentStore =>
  store as unknown as AgentStore;

const policy = (
  overrides: Partial<ResolvedCompactionPolicy> = {}
): ResolvedCompactionPolicy => ({
  ...resolvePolicy({ contextWindow: 128_000 }),
  keepRecentTokens: 1,
  minSummarizeTokens: 1,
  pruneToolResults: false,
  ...overrides,
});

const buildAgent = (
  store: FakeStore,
  summarize: SummarizeFn = () =>
    Promise.resolve({
      text: "A short structured summary.",
      finishReason: "stop",
    })
): Agent =>
  new Agent({
    approvalPolicy: "edit",
    name: "main",
    sessionId: "session-1",
    session: new AgentSession({ turns: [] }),
    store: asStore(store),
    context: new AgentContext({
      sandbox: testSandbox("/tmp", "/tmp/sessions/session-1"),

      sessionId: "session-1",
      projectDirs: ["/tmp"],
      sessionDir: "/tmp/sessions/session-1",
      model: testModel(),
      compaction: policy(),
      summarize,
    }),
    model: testModel(),
    resolveModel: testResolveModel,
  });

const readAll = async (
  stream: ReadableStream<AgentStreamEvent<AgentToolSet>>
): Promise<AgentStreamEvent<AgentToolSet>[]> => {
  const events: AgentStreamEvent<AgentToolSet>[] = [];
  const reader = stream.getReader();

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    events.push(value);
  }

  return events;
};

describe("手工压缩的 stream signal", () => {
  test("摘要写成一条独立的 compaction turn 并落库", async () => {
    const store = new FakeStore();
    const agent = buildAgent(store);
    const finished: string[] = [];

    const stream = await agent.stream({
      turns: compactableTurns(),
      model: testModel(),
      streamId: "test-stream",
      signal: { type: "compaction", trigger: "manual" },
      onFinish: (status) => {
        finished.push(status);
        return Promise.resolve();
      },
    });

    const events = await readAll(stream);

    expect(events).toMatchObject([
      { type: "turn.start", turnType: "compaction" },
      { type: "step.start" },
      { type: "compaction.start" },
      { type: "compaction.end" },
      { type: "step.finish" },
      { type: "turn.finish" },
    ]);

    const [start] = events;
    if (start?.type !== "turn.start") {
      throw new Error("missing turn.start");
    }
    const end = events.find((event) => event.type === "compaction.end");
    const startMarker = events.find(
      (event) => event.type === "compaction.start"
    );
    if (
      end?.type !== "compaction.end" ||
      startMarker?.type !== "compaction.start"
    ) {
      throw new Error("missing compaction boundary");
    }
    // 手工路径的 part 与记录共用一个 id，切点写在记录里。
    expect(end.record).toMatchObject({
      id: startMarker.id,
      retainedFromTurnId: "u2",
      trigger: "manual",
    });

    const [inserted] = store.inserted;
    // 压缩 turn 线性追加：挂在原 head 下，不再改写保留段的 parentId。
    expect(inserted).toMatchObject({
      parentId: "u2",
      type: "compaction",
    });

    const turn = inserted!.content;
    expect(turn).toMatchObject({
      id: start.turnId,
      status: "done",
      type: "compaction",
    });

    expect(finished).toStrictEqual(["done"]);
  });

  test("step hooks 围住压缩 step", async () => {
    const agent = buildAgent(new FakeStore());
    const stepHooks: string[] = [];
    agent.hooks.on("step_start", (event) => {
      stepHooks.push(`start:${event.stepType}`);
    });
    agent.hooks.on("step_end", (event) => {
      stepHooks.push(`end:${event.status}`);
    });

    const stream = await agent.stream({
      turns: compactableTurns(),
      model: testModel(),
      streamId: "test-stream",
      signal: { type: "compaction", trigger: "manual" },
      onFinish: async () => {},
    });
    await readAll(stream);

    expect(stepHooks).toStrictEqual(["start:compaction", "end:done"]);
  });

  test("step_start 的 model 补丁决定摘要模型", async () => {
    const store = new FakeStore();
    const agent = buildAgent(store);
    agent.hooks.on("step_start", (event) =>
      event.stepType === "compaction"
        ? {
            model: { providerId: "test-provider", modelId: "compaction-model" },
          }
        : undefined
    );

    const stream = await agent.stream({
      turns: compactableTurns(),
      model: testModel(),
      streamId: "test-stream",
      signal: { type: "compaction", trigger: "manual" },
      onFinish: async () => {},
    });
    const events = await readAll(stream);

    // 事件和落库的 step 都报告实际使用的模型，不能还停在请求模型上。
    const stepStart = events.find((event) => event.type === "step.start");
    expect(stepStart).toMatchObject({ request: { model: "compaction-model" } });
    expect(store.inserted[0]?.content).toMatchObject({
      type: "compaction",
      content: [{ type: "compaction", request: { model: "compaction-model" } }],
    });
  });

  test("没有可压缩内容时同步失败，不产生流", async () => {
    const store = new FakeStore();
    const agent = buildAgent(store);

    await expect(
      agent.stream({
        turns: asTurns(userTurn("u1", "hi")),
        model: testModel(),
        streamId: "test-stream",
        signal: { type: "compaction", trigger: "manual" },
        onFinish: async () => {},
      })
    ).rejects.toBeInstanceOf(NothingToCompactError);
    expect(store.inserted).toHaveLength(0);
  });

  test("abort 撤掉 streaming 标记并以 canceled 收尾", async () => {
    const store = new FakeStore();
    const agent = buildAgent(
      store,
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true }
          );
        })
    );
    const finished: string[] = [];
    const stepHooks: string[] = [];
    agent.hooks.on("step_start", (event) => {
      stepHooks.push(`start:${event.stepType}`);
    });
    agent.hooks.on("step_end", (event) => {
      stepHooks.push(`end:${event.status}`);
    });

    const stream = await agent.stream({
      turns: compactableTurns(),
      model: testModel(),
      streamId: "test-stream",
      signal: { type: "compaction", trigger: "manual" },
      onFinish: (status) => {
        finished.push(status);
        return Promise.resolve();
      },
    });

    agent.abort();
    const events = await readAll(stream);

    expect(events.map((event) => event.type)).toContain("compaction.error");
    expect(events.map((event) => event.type)).not.toContain("turn.finish");
    expect(store.inserted).toHaveLength(0);
    expect(finished).toStrictEqual(["canceled"]);
    expect(stepHooks).toStrictEqual(["start:compaction", "end:aborted"]);
  });
});
