import type { AgentTurn } from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import type { ToolSet } from "ai";
import { describe, expect, test } from "vitest";

import { AgentContext } from "../../src/agent-context.js";
import { AgentSession } from "../../src/agent-session.js";
import { Agent } from "../../src/agents.js";
import type { ContextFile } from "../../src/context-files.js";
import { renderProjectContext } from "../../src/context-files.js";
import type { AgentStore, TurnRecord } from "../../src/storage/index.js";
import type { SessionRecord, SessionWrite } from "../../src/storage/types.js";
import {
  buildPromptTurn,
  createSubagent,
  restrictToTools,
  readSubagentResult,
  resolveSubagentSession,
  selectSubagentTools,
} from "../../src/subagent/create.js";
import type { SubagentDefinition } from "../../src/subagent/definitions.js";
import {
  getSubagentDefinition,
  SUBAGENT_DEFINITIONS,
} from "../../src/subagent/definitions.js";
import type { CallTargetResolver } from "../../src/tools/execution.js";
import type { AgentToolSet } from "../../src/types.js";
import { testModel, testResolveModel } from "../helpers/model-target.js";
import { testSandbox } from "../helpers/sandbox.js";

/** 一个什么都不解析的转调入口；用来验证它有没有跟着工具集走。 */
const passthroughRoute: CallTargetResolver = (toolCall) => ({
  toolName: toolCall.toolName,
  input: toolCall.input,
});

/** 父注册的审批函数；子 agent 应当原样继承。 */
const askPattern = () => ({ decision: "ask" as const });

/**
 * 只实现 resolveSubagentSession 真正用到的那三个方法。
 *
 * 这个测试不碰数据库：仓库里没有任何测试会连真实 sqlite，为一个函数引入
 * libsql 测试基建不划算。其余方法用不到，所以不实现。
 */
class FakeStore {
  readonly saved: SessionWrite[] = [];
  readonly #byParentToolCall = new Map<string, SessionRecord>();
  readonly #turns = new Map<string, TurnRecord[]>();

  /** 预置一个"已经派生过"的子会话，模拟父 turn 被 resume 时的场景。 */
  seedChild(
    parentSessionId: string,
    toolCallId: string,
    turns: AgentTurn<AgentToolSet>[]
  ): string {
    const id = `child-${this.#byParentToolCall.size}`;
    this.#byParentToolCall.set(`${parentSessionId}/${toolCallId}`, {
      id,
    } as SessionRecord);
    this.#turns.set(
      id,
      turns.map((turn) => ({ content: turn }) as TurnRecord)
    );
    return id;
  }

  findSessionByParentToolCall({
    parentSessionId,
    toolCallId,
  }: {
    parentSessionId: string;
    toolCallId: string;
  }): Promise<SessionRecord | null> {
    return Promise.resolve(
      this.#byParentToolCall.get(`${parentSessionId}/${toolCallId}`) ?? null
    );
  }

  saveSession(session: SessionWrite): Promise<boolean> {
    this.saved.push(session);
    return Promise.resolve(true);
  }

  getBranchTurns(sessionId: string): Promise<TurnRecord[]> {
    return Promise.resolve(this.#turns.get(sessionId) ?? []);
  }

  /** 只用名字分配读到的东西：这个父会话已经派出去的子行。 */
  listChildSessions(parentSessionId: string): Promise<SessionRecord[]> {
    return Promise.resolve(
      this.saved
        .filter((session) => session.parentSessionId === parentSessionId)
        .map((session) => session as unknown as SessionRecord)
    );
  }

  findSessionBySubagentName(): Promise<SessionRecord | null> {
    return Promise.resolve(null);
  }
}

const asStore = (store: FakeStore): AgentStore =>
  store as unknown as AgentStore;

const definition: SubagentDefinition = {
  name: "explore",
  description: "Read-heavy agent.",
  instructions: "Find things.",
};

/** task 调用里那句给用户看的短描述，落库时就是子会话的 title。 */
const taskLabel = "Find the thing";

const assistantTurn = (
  text: string,
  status: "done" | "error" = "done"
): AgentTurn<AgentToolSet> =>
  ({
    id: "turn-assistant",
    type: "assistant",
    createdAt: 0,
    status,
    content: [
      {
        id: "step-1",
        type: "assistant",
        createdAt: 0,
        status: "done",
        request: unrecordedRequestOf("test"),
        content: [{ type: "text", text, state: "done", createdAt: 0 }],
      },
    ],
  }) as AgentTurn<AgentToolSet>;

/** 取出 prompt turn 里那段文本，断言时用。 */
const textOf = (turn: AgentTurn<AgentToolSet>): string | undefined => {
  const [step] = turn.content;
  const [part] = step?.content ?? [];
  return part?.type === "text" ? part.text : undefined;
};

describe(resolveSubagentSession, () => {
  test("creates a child session when the call has not run before", async () => {
    const store = new FakeStore();

    const { sessionId, turns } = await resolveSubagentSession(asStore(store), {
      parentSessionId: "parent-1",
      toolCallId: "call-1",
      description: taskLabel,
      prompt: "Find the thing.",
      approvalPolicy: "edit",
    });

    expect(store.saved).toHaveLength(1);
    expect(store.saved[0]).toMatchObject({
      id: sessionId,
      kind: "subagent",
      parentSessionId: "parent-1",
      parentToolCallId: "call-1",
      subagentName: "AGENT-1",
    });
    // title 必须非空：运行时读这一行来决定要不要生成标题，读到空标题就会为
    // 一个没人看的会话白花一次模型调用。取的是 task 调用里那句短描述，因为
    // 那是这行唯一的可读标签。
    expect(store.saved[0]?.title).toBe(taskLabel);

    expect(turns.map((turn) => [turn.type, textOf(turn)])).toStrictEqual([
      ["user", "Find the thing."],
    ]);
  });

  test("puts the parent's policy and botId on the child row", async () => {
    const store = new FakeStore();

    await resolveSubagentSession(asStore(store), {
      parentSessionId: "parent-1",
      toolCallId: "call-1",
      description: taskLabel,
      prompt: "Find the thing.",
      // The parent tightens to Read-Only. The child row copies this value and must not fall back to Standard.
      approvalPolicy: "readonly",
      botId: "b-parent",
    });

    expect(store.saved[0]).toMatchObject({
      approvalPolicy: "readonly",
      botId: "b-parent",
    });
  });

  test("reuses the existing child session instead of starting over", async () => {
    const store = new FakeStore();
    const existingId = store.seedChild("parent-1", "call-1", [
      buildPromptTurn("Find the thing."),
      assistantTurn("Found it."),
    ]);

    const { sessionId, turns } = await resolveSubagentSession(asStore(store), {
      parentSessionId: "parent-1",
      toolCallId: "call-1",
      description: taskLabel,
      prompt: "Find the thing.",
      approvalPolicy: "edit",
    });

    expect(sessionId).toBe(existingId);
    // The reuse path writes no second row; the new brief is appended to the end
    // of the child's own transcript instead of the whole thing being discarded:
    // running the call again is one more sentence to the same subagent.
    expect(store.saved).toHaveLength(0);
    expect(turns.map(textOf)).toStrictEqual([
      "Find the thing.",
      "Found it.",
      "Find the thing.",
    ]);
    expect(readSubagentResult(turns).report).toBe("Found it.");
  });

  test("falls back to the prompt when the row exists but no turn landed", async () => {
    const store = new FakeStore();
    const existingId = store.seedChild("parent-1", "call-1", []);

    const { sessionId, turns } = await resolveSubagentSession(asStore(store), {
      parentSessionId: "parent-1",
      toolCallId: "call-1",
      description: taskLabel,
      prompt: "Find the thing.",
      approvalPolicy: "edit",
    });

    // 进程恰好死在"写了行"和"写了第一轮"之间的场景：喂一个空 transcript
    // 会让子 agent 连自己的任务书都没有。
    expect(sessionId).toBe(existingId);
    expect(turns).toHaveLength(1);
    expect(turns[0] && textOf(turns[0])).toBe("Find the thing.");
  });

  test("tells two calls in the same parent apart", async () => {
    const store = new FakeStore();

    const first = await resolveSubagentSession(asStore(store), {
      parentSessionId: "parent-1",
      toolCallId: "call-1",
      description: taskLabel,
      prompt: "First.",
      approvalPolicy: "edit",
    });
    const second = await resolveSubagentSession(asStore(store), {
      parentSessionId: "parent-1",
      toolCallId: "call-2",
      description: taskLabel,
      prompt: "Second.",
      approvalPolicy: "edit",
    });

    expect(first.sessionId).not.toBe(second.sessionId);
    expect(store.saved).toHaveLength(2);
  });
});

describe(selectSubagentTools, () => {
  const tools = {
    bash: {},
    grep: {},
    questionnaire: {},
    "create-subagent": {},
    "list-agents": {},
    "send-message": {},
    "stop-agent": {},
  } as unknown as Parameters<typeof selectSubagentTools>[0];
  test("always drops the delegation tools and the questionnaire", () => {
    expect(Object.keys(selectSubagentTools(tools, definition))).toStrictEqual([
      "bash",
      "grep",
    ]);
  });

  test("keeps only the definition's allow-list when it has one", () => {
    const narrowed: SubagentDefinition = { ...definition, tools: ["grep"] };
    expect(Object.keys(selectSubagentTools(tools, narrowed))).toStrictEqual([
      "grep",
    ]);
  });

  test("drops the delegation tools even when the allow-list asks for them", () => {
    const narrowed: SubagentDefinition = { ...definition, tools: ["task"] };
    expect(Object.keys(selectSubagentTools(tools, narrowed))).toStrictEqual([]);
  });
});

describe("the built-in subagents", () => {
  test("the read-only ones cannot write, edit, or run a command", () => {
    for (const name of ["explore", "plan"]) {
      expect(getSubagentDefinition(name)?.tools).toStrictEqual([
        "read-file",
        "glob",
        "grep",
        "load-skill",
        "memory-list",
        "memory-read",
        "search-transcripts",
        "read-transcript",
        "trace-overview",
        "trace-query",
        "trace-inspect",
      ]);
    }
  });

  test("each one is told its last message must be the report", () => {
    for (const subagent of SUBAGENT_DEFINITIONS) {
      expect(subagent.instructions).toContain(
        "Your last message must be the text report itself."
      );
    }
  });
});

describe(restrictToTools, () => {
  test("keeps the record only for the tools the subagent kept", () => {
    const kept = {
      bash: {},
      linear__list_issues: {},
    } as unknown as ToolSet;
    const inherited = restrictToTools(
      new Map([
        ["bash", "direct" as const],
        ["linear__list_issues", "deferred" as const],
        ["notion__search", "deferred" as const],
      ]),
      kept
    );

    expect([...inherited]).toStrictEqual([
      ["bash", "direct"],
      ["linear__list_issues", "deferred"],
    ]);
  });
});

describe("subagent 的 abort scope", () => {
  /**
   * 造一个真的父 agent：`context.abortSignal` 由它的构造函数设成自己的
   * controller，这正是 `createSubagent` 要接过去的东西。
   */
  const buildParent = (): Agent =>
    new Agent({
      approvalPolicy: "edit",
      name: "main",
      sessionId: "parent-session",
      session: new AgentSession({ turns: [] }),
      store: asStore(new FakeStore()),
      context: new AgentContext({
        sandbox: testSandbox("/tmp", "/tmp/sessions/parent-session"),

        sessionId: "parent-session",
        projectDirs: ["/tmp"],
        sessionDir: "/tmp/sessions/parent-session",
        model: testModel(),
      }),
      model: testModel(),
      resolveModel: testResolveModel,
    });

  const spawnChild = (parent: Agent) =>
    createSubagent(
      {
        context: parent.context,
        tools: {},
        toolExposure: new Map(),
        toolRoute: new Map(),
        resolveModel: parent.resolveModel,
        sessionId: parent.sessionId,
        toolCallId: "call-1",
        approvalPolicy: parent.approvalPolicy,
      },
      {
        definition,
        prompt: "Find the thing.",
        store: asStore(new FakeStore()),
        description: taskLabel,
      }
    );

  test("父停不会顺手停掉子 agent", async () => {
    const parent = buildParent();
    const { agent: child } = await spawnChild(parent);

    expect(child.context.abortSignal?.aborted).toBeFalsy();

    parent.abort();

    // 停父会话时要不要连子代理一起停，由会话层在那一刻决定，不由派生时接过来
    // 的信号决定——信号是死的，只给得出一个答案。
    expect(child.context.abortSignal?.aborted).toBeFalsy();
  });

  test("子 agent 自己停不牵连父", async () => {
    const parent = buildParent();
    const { agent: child } = await spawnChild(parent);

    child.abort();

    expect(child.context.abortSignal?.aborted).toBeTruthy();
    expect(parent.context.abortSignal?.aborted).toBeFalsy();
  });

  test("父已经停了才派生出来的子 agent 仍然能跑", async () => {
    const parent = buildParent();
    parent.abort();

    const { agent: child } = await spawnChild(parent);

    expect(child.context.abortSignal?.aborted).toBeFalsy();
  });
});

describe("subagent 继承审批函数", () => {
  test("父的函数在子 agent 里仍然生效", async () => {
    const { agent: child } = await createSubagent(
      {
        context: new AgentContext({
          sandbox: testSandbox("/tmp", "/tmp/sessions/parent-session"),

          sessionId: "parent-session",
          projectDirs: ["/tmp"],
          sessionDir: "/tmp/sessions/parent-session",
          model: testModel(),
        }),
        tools: {},
        toolExposure: new Map(),
        toolRoute: new Map(),
        resolveModel: testResolveModel,
        sessionId: "parent-session",
        toolCallId: "call-1",
        approvalPolicy: "edit",
        toolApprovalPattern: askPattern,
      },
      {
        definition,
        prompt: "Find the thing.",
        store: asStore(new FakeStore()),
        description: taskLabel,
      }
    );

    // The parent's function follows the tool set with its full answer: a call
    // that needs approval parks the child, and a person answers it from the
    // parent session.
    // The pattern may answer at once, so the value is what is resolved: the
    // point of the case is the answer, not whether it arrived in a promise.
    await expect(
      Promise.resolve(child.toolApprovalPattern?.({} as never))
    ).resolves.toStrictEqual({ decision: "ask" });
  });
});

describe("a subagent inherits the approval policy", () => {
  test("the child row copies the effective policy of the parent", async () => {
    const store = new FakeStore();

    const { agent: child } = await createSubagent(
      {
        context: new AgentContext({
          sandbox: testSandbox("/tmp", "/tmp/sessions/parent-session"),

          sessionId: "parent-session",
          projectDirs: ["/tmp"],
          sessionDir: "/tmp/sessions/parent-session",
          model: testModel(),
        }),
        tools: {},
        toolExposure: new Map(),
        toolRoute: new Map(),
        resolveModel: testResolveModel,
        sessionId: "parent-session",
        toolCallId: "call-1",
        approvalPolicy: "readonly",
      },
      {
        definition,
        prompt: "Find the thing.",
        store: asStore(store),
        description: taskLabel,
      }
    );

    // The row value and the agent value both follow the parent. A single copy leaves the other at Standard with no error.
    expect(store.saved.at(0)?.approvalPolicy).toBe("readonly");
    expect(child.approvalPolicy).toBe("readonly");
  });
});

describe("subagent 继承转调入口", () => {
  test("子 agent 不跑扩展，转调照样可用", async () => {
    // 子会话复制工具集，但不注册扩展。转调解析若挂在扩展或 capability 上，
    // 这里就会退化成「工具在册、声明集里没有、也调不动」。
    const { agent: child } = await createSubagent(
      {
        context: new AgentContext({
          sandbox: testSandbox("/tmp", "/tmp/sessions/parent-session"),

          sessionId: "parent-session",
          projectDirs: ["/tmp"],
          sessionDir: "/tmp/sessions/parent-session",
          model: testModel(),
        }),
        tools: { "call-tool": {} } as unknown as ToolSet,
        toolExposure: new Map([["call-tool", "direct" as const]]),
        toolRoute: new Map([["call-tool", passthroughRoute]]),
        resolveModel: testResolveModel,
        sessionId: "parent-session",
        toolCallId: "call-1",
        approvalPolicy: "edit",
      },
      {
        definition,
        prompt: "Find the thing.",
        store: asStore(new FakeStore()),
        description: taskLabel,
      }
    );

    expect(child.toolRoute.get("call-tool")).toBe(passthroughRoute);
    expect(child.toolExposure.get("call-tool")).toBe("direct");
  });
});

describe("subagent 继承项目说明", () => {
  const parentContextFiles: ContextFile[] = [
    { path: "/repo/AGENTS.md", content: "Always run the tests." },
  ];
  const projectSection = {
    id: "project",
    render: (): string => renderProjectContext(parentContextFiles),
  };

  const buildParent = (): Agent =>
    new Agent({
      approvalPolicy: "edit",
      name: "main",
      sessionId: "parent-session",
      session: new AgentSession({ turns: [] }),
      store: asStore(new FakeStore()),
      context: new AgentContext({
        sandbox: testSandbox("/tmp", "/tmp/sessions/parent-session"),

        sessionId: "parent-session",
        projectDirs: ["/tmp"],
        sessionDir: "/tmp/sessions/parent-session",
        model: testModel(),
        instructionsSections: [projectSection],
      }),
      model: testModel(),
      resolveModel: testResolveModel,
    });

  test("子 agent 拿到父加载的那份文件，并且写进了 system prompt", async () => {
    const parent = buildParent();
    const { agent: child } = await createSubagent(
      {
        context: parent.context,
        tools: {},
        toolExposure: new Map(),
        toolRoute: new Map(),
        resolveModel: parent.resolveModel,
        sessionId: parent.sessionId,
        toolCallId: "call-1",
        approvalPolicy: parent.approvalPolicy,
      },
      {
        definition,
        prompt: "Find the thing.",
        store: asStore(new FakeStore()),
        description: taskLabel,
      }
    );

    expect(child.context.instructionsSections).toStrictEqual([projectSection]);
    expect(child.instructions).toContain(
      '<project_instructions path="/repo/AGENTS.md">'
    );
    expect(child.instructions).toContain("Always run the tests.");
    expect(child.instructions).toContain(definition.instructions);
  });
});

describe(readSubagentResult, () => {
  test("reports the last thing the subagent said", () => {
    expect(
      readSubagentResult([buildPromptTurn("Go."), assistantTurn("Done.")])
    ).toStrictEqual({ report: "Done.", status: "done" });
  });

  test("carries the turn's own ending, not a flattened one", () => {
    expect(
      readSubagentResult([assistantTurn("Broke.", "error")])
    ).toStrictEqual({
      report: "Broke.",
      status: "error",
    });
  });

  test("reports an error when there is no assistant turn to read", () => {
    expect(readSubagentResult([buildPromptTurn("Go.")])).toStrictEqual({
      report: "",
      status: "error",
    });
  });
});
