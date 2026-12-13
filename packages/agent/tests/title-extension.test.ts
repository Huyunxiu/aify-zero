import { TITLE_PART_KIND, TITLE_PLUGIN_ID } from "@workspace/agent-client";
import type {
  AgentStreamEvent,
  AgentUserTurn,
  StepSource,
} from "@workspace/agent-client";
import { describe, expect, test, vi } from "vitest";

import {
  TitleExtension,
  sessionTitle,
} from "../src/extensions/builtin/title.js";
import { Capabilities } from "../src/extensions/capabilities.js";
import { TaskTracker, noLease } from "../src/extensions/lifecycle.js";
import { ExtensionManager } from "../src/extensions/manager.js";
import { HooksManager } from "../src/hooks-manager.js";
import type {
  GeneratedText,
  ModelGateway,
} from "../src/kernel/model-gateway.js";
import { ZERO_USAGE } from "../src/kernel/usage.js";
import type { AgentStore } from "../src/storage/index.js";
import type { AgentToolSet } from "../src/types.js";
import { asTurns, userTurn } from "./compaction/fixtures.js";
import { testSandbox } from "./helpers/sandbox.js";

const generated = (text: string): GeneratedText => ({
  text,
  usage: ZERO_USAGE,
  finishReason: "stop",
});

const userTurns = () => asTurns(userTurn("u1", "what is the weather in NYC"));

/** A promise whose resolver one test holds. */
const gate = () => {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, promise };
};

/** 一条定时器到点的回合：它是 user turn，但 step 上带着系统来源。 */
const timerTurn = (id: string): AgentUserTurn => {
  const turn = userTurn(id, "timer fired");
  return {
    ...turn,
    content: turn.content.map((step) => ({
      ...step,
      source: "timer" as const,
    })),
  };
};

/** turn_created 事件的替身；标题任务只读 sessionId、turnId 和 model。 */
const turnCreatedEvent = {
  sessionId: "s1",
  turnId: "t1",
  model: { providerId: "test-provider", modelId: "m1" },
};

/** 只实现标题路径用到的读写。 */
const makeStore = (existing: string | undefined) => {
  const titles: string[] = [];
  const store = {
    getSessionById: () =>
      Promise.resolve(existing === undefined ? null : { title: existing }),
    updateSessionById: (_id: string, title: string) => {
      titles.push(title);
      return Promise.resolve(1);
    },
  };
  return { store: store as unknown as AgentStore, titles };
};

const turnWithSource = (
  id: string,
  text: string,
  source: StepSource
): AgentUserTurn => {
  const turn = userTurn(id, text);
  return {
    ...turn,
    content: turn.content.map((step) => ({
      ...step,
      source,
    })),
  };
};

/** Install an extension through ExtensionManager with stub capabilities. */
const install = async (
  extension: TitleExtension,
  deps: ReadonlyMap<string, unknown>
) => {
  const hooks =
    (deps.get(Capabilities.hooks.id) as HooksManager | undefined) ??
    new HooksManager();
  const capabilities = new Map(deps);
  if (!capabilities.has(Capabilities.approvalPolicy.id)) {
    capabilities.set(Capabilities.approvalPolicy.id, () => "edit");
  }
  const manager = new ExtensionManager({
    agent: {
      name: "main",
      sessionId: "s1",
      projectDirs: ["/tmp/aify-title-test"],
      sessionDir: "/tmp/aify-title-test",
    },
    environment: {
      sessionId: "s1",
      projectDirs: ["/tmp/aify-title-test"],
      primaryProjectDir: "/tmp/aify-title-test",
      sessionDir: "/tmp/aify-title-test",
      sandbox: testSandbox("/tmp/aify-title-test", "/tmp/aify-title-test"),
    },
    capabilities,
    tools: {},
    registerTool: () => {},
    unregisterTool: () => {},
    hooks,
  });

  await manager.add(extension);
  return {
    emitTurnCreated: (event = turnCreatedEvent) =>
      hooks.emit("turn_created", event, {}),
  };
};

describe(TitleExtension, () => {
  test("writes the generated title and its protocol events", async () => {
    const { store, titles } = makeStore("");
    const events: AgentStreamEvent<AgentToolSet>[] = [];
    const model: ModelGateway = {
      languageModel: () => {
        throw new Error("the title task does not stream");
      },
      generateText: () => Promise.resolve(generated("Weather in NYC")),
    };
    const hooks = new HooksManager();

    const installer = await install(
      new TitleExtension(),
      new Map<string, unknown>([
        [Capabilities.model.id, model],
        [Capabilities.store.id, store],
        [
          Capabilities.events.id,
          {
            write: (event: AgentStreamEvent<AgentToolSet>) => {
              events.push(event);
              return Promise.resolve();
            },
          },
        ],
        [Capabilities.hooks.id, hooks],
        [Capabilities.transcript.id, { turns: userTurns }],
        [Capabilities.abortSignal.id, () => {}],
      ])
    );

    await installer.emitTurnCreated();

    await vi.waitFor(() => {
      expect(titles).toStrictEqual(["Weather in NYC"]);
    });

    expect(events.map((event) => event.type)).toStrictEqual([
      "step.start",
      "extension.part.upsert",
      "extension.part.end",
      "step.finish",
    ]);
    expect(events[0]).toMatchObject({
      type: "step.start",
      stepType: "extension",
      pluginId: TITLE_PLUGIN_ID,
      kind: TITLE_PART_KIND,
    });
    expect(events[1]).toMatchObject({
      type: "extension.part.upsert",
      pluginId: TITLE_PLUGIN_ID,
      kind: TITLE_PART_KIND,
      visibility: "silent",
      onInterrupt: "retract",
    });
    expect(events[2]).toMatchObject({
      type: "extension.part.end",
      pluginId: TITLE_PLUGIN_ID,
      kind: TITLE_PART_KIND,
      data: { title: "Weather in NYC" },
    });
  });

  test("titles external human channel turns (origin: user) and skips external system turns (origin: system)", async () => {
    const { store, titles } = makeStore("");
    const prompts: string[] = [];
    const model: ModelGateway = {
      languageModel: () => {
        throw new Error("the title task does not stream");
      },
      generateText: (_ref, request) => {
        prompts.push(request.prompt);
        return Promise.resolve(generated("Feishu question"));
      },
    };

    const installer = await install(
      new TitleExtension(),
      new Map<string, unknown>([
        [Capabilities.model.id, model],
        [Capabilities.store.id, store],
        [Capabilities.events.id, { write: () => Promise.resolve() }],
        [Capabilities.hooks.id, new HooksManager()],
        [
          Capabilities.transcript.id,
          {
            turns: () =>
              asTurns(
                turnWithSource("u1", "Feishu user question", {
                  origin: "user",
                  pluginId: "acme.feishu",
                  kind: "dm",
                }),
                turnWithSource("u2", "GitHub webhook noise", {
                  origin: "system",
                  pluginId: "acme.github",
                  kind: "webhook",
                })
              ),
          },
        ],
        [Capabilities.abortSignal.id, () => {}],
      ])
    );

    await installer.emitTurnCreated();

    await vi.waitFor(() => {
      expect(titles).toStrictEqual(["Feishu question"]);
    });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Feishu user question");
    expect(prompts[0]).not.toContain("GitHub webhook noise");
  });

  test("skips a timer notice and takes the earlier user turn", async () => {
    const { store } = makeStore("");
    const prompts: string[] = [];
    const model: ModelGateway = {
      languageModel: () => {
        throw new Error("the title task does not stream");
      },
      generateText: (_ref, request) => {
        prompts.push(request.prompt);
        return Promise.resolve(generated("Weather in NYC"));
      },
    };

    const installer = await install(
      new TitleExtension(),
      new Map<string, unknown>([
        [Capabilities.model.id, model],
        [Capabilities.store.id, store],
        [Capabilities.events.id, { write: () => Promise.resolve() }],
        [Capabilities.hooks.id, new HooksManager()],
        [
          Capabilities.transcript.id,
          {
            turns: () =>
              asTurns(
                userTurn("u1", "what is the weather in NYC"),
                timerTurn("u2")
              ),
          },
        ],
        [Capabilities.abortSignal.id, () => {}],
      ])
    );

    await installer.emitTurnCreated();

    // 定时器到点不是用户说的话：取样的仍是 u1 的正文，不是 timer 那一行。
    await vi.waitFor(() => {
      expect(prompts).toHaveLength(1);
    });
    expect(prompts[0]).toContain("what is the weather in NYC");
    expect(prompts[0]).not.toContain("timer fired");
  });

  test("keeps the title inside the limit the prompt asks for", async () => {
    const { store, titles } = makeStore("");
    const model: ModelGateway = {
      languageModel: () => {
        throw new Error("the title task does not stream");
      },
      generateText: () =>
        Promise.resolve(
          generated(
            "  User   asking about\n the weather in New York City, in detail  "
          )
        ),
    };

    const installer = await install(
      new TitleExtension(),
      new Map<string, unknown>([
        [Capabilities.model.id, model],
        [Capabilities.store.id, store],
        [Capabilities.events.id, { write: () => Promise.resolve() }],
        [Capabilities.hooks.id, new HooksManager()],
        [Capabilities.transcript.id, { turns: userTurns }],
        [Capabilities.abortSignal.id, () => {}],
      ])
    );

    await installer.emitTurnCreated();

    // The prompt asks for one short line. A prompt is not a check: a model that
    // answers with a paragraph still has to land inside the limit.
    await vi.waitFor(() => {
      expect(titles).toStrictEqual(["User asking about the weather"]);
    });
  });

  test("cuts the title on a character boundary", () => {
    const family = "👩‍👩‍👧‍👦";
    const kept = `${"a".repeat(29)}${family}`;

    // The family is one character to a reader and seven code points to a string.
    expect(sessionTitle(`${kept}b`)).toBe(kept);
  });

  test("keeps an existing title", async () => {
    const { store, titles } = makeStore("Named by the caller");
    const generateText = vi.fn<() => Promise<GeneratedText>>(() =>
      Promise.resolve(generated("ignored"))
    );

    const installer = await install(
      new TitleExtension(),
      new Map<string, unknown>([
        [
          Capabilities.model.id,
          {
            languageModel: () => {
              throw new Error("the title task does not stream");
            },
            generateText,
          },
        ],
        [Capabilities.store.id, store],
        [Capabilities.events.id, { write: () => Promise.resolve() }],
        [Capabilities.hooks.id, new HooksManager()],
        [Capabilities.transcript.id, { turns: userTurns }],
        [Capabilities.abortSignal.id, () => {}],
      ])
    );

    await installer.emitTurnCreated();

    // 处理器的第一件事是读会话行；等它跑完这一轮再断言。
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(generateText).not.toHaveBeenCalled();
    expect(titles).toStrictEqual([]);
  });
});

describe("the title task outliving its run", () => {
  test("starts in the background and does not delay the turn", async () => {
    const { store, titles } = makeStore("");
    const answer = gate();
    const model: ModelGateway = {
      languageModel: () => {
        throw new Error("the title task does not stream");
      },
      generateText: async () => {
        await answer.promise;
        return generated("Weather in NYC");
      },
    };

    const installer = await install(
      new TitleExtension(),
      new Map<string, unknown>([
        [Capabilities.model.id, model],
        [Capabilities.store.id, store],
        [Capabilities.events.id, { write: () => Promise.resolve() }],
        [Capabilities.hooks.id, new HooksManager()],
        [Capabilities.transcript.id, { turns: userTurns }],
        [Capabilities.abortSignal.id, () => new AbortController().signal],
      ])
    );

    const returned = installer.emitTurnCreated();

    expect(titles).toStrictEqual([]);

    answer.open();
    await returned;
    await vi.waitFor(() => {
      expect(titles).toStrictEqual(["Weather in NYC"]);
    });
  });

  test("settles the step in storage when the run already ended", async () => {
    const { store, titles } = makeStore("");
    const hooks = new HooksManager();
    const titlesHeard: string[] = [];
    hooks.on("session_title_generated", (event) => {
      titlesHeard.push(event.title);
    });
    const answer = gate();
    const model: ModelGateway = {
      languageModel: () => {
        throw new Error("the title task does not stream");
      },
      generateText: async () => {
        await answer.promise;
        return generated("Weather in NYC");
      },
    };
    const events: AgentStreamEvent<AgentToolSet>[] = [];

    const installer = await install(
      new TitleExtension(),
      new Map<string, unknown>([
        [Capabilities.model.id, model],
        [Capabilities.store.id, store],
        [
          Capabilities.events.id,
          {
            write: (event: AgentStreamEvent<AgentToolSet>) => {
              events.push(event);
              return Promise.resolve();
            },
          },
        ],
        [Capabilities.hooks.id, hooks],
        [Capabilities.transcript.id, { turns: userTurns }],
        [Capabilities.abortSignal.id, () => new AbortController().signal],
      ])
    );

    // The turn creation returns, and the run it belongs to ends. The task is
    // still running.
    await installer.emitTurnCreated();
    expect(titles).toStrictEqual([]);

    answer.open();

    await vi.waitFor(() => {
      expect(titles).toStrictEqual(["Weather in NYC"]);
    });
    expect(titlesHeard).toStrictEqual(["Weather in NYC"]);
    // The step record settles, so the transcript does not keep a streaming title.
    expect(events.some((event) => event.type === "step.finish")).toBeTruthy();
  });

  test("writes no title after a cancel", async () => {
    const { store, titles } = makeStore("");
    const tracker = new TaskTracker();
    const events: AgentStreamEvent<AgentToolSet>[] = [];
    const model: ModelGateway = {
      languageModel: () => {
        throw new Error("the title task does not stream");
      },
      generateText: (_model, request) =>
        new Promise<GeneratedText>((_resolve, reject) => {
          request.abortSignal?.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true }
          );
        }),
    };

    const installer = await install(
      new TitleExtension(),
      new Map<string, unknown>([
        [Capabilities.model.id, model],
        [Capabilities.store.id, store],
        [
          Capabilities.events.id,
          {
            write: (event: AgentStreamEvent<AgentToolSet>) => {
              events.push(event);
              return Promise.resolve();
            },
          },
        ],
        [Capabilities.hooks.id, new HooksManager()],
        [Capabilities.transcript.id, { turns: userTurns }],
        [Capabilities.abortSignal.id, () => new AbortController().signal],
        [Capabilities.tasks.id, tracker.bindLease(() => noLease())],
      ])
    );

    await installer.emitTurnCreated();
    await vi.waitFor(() => {
      expect(events.length).toBeGreaterThan(0);
    });

    await tracker.cancelAll({ close: true });

    expect(titles).toStrictEqual([]);
    expect(events.map((event) => event.type)).not.toContain(
      "extension.part.end"
    );
    expect(events.map((event) => event.type)).not.toContain("step.finish");
  });

  test("does not store a title the stop overtook", async () => {
    const { store, titles } = makeStore("");
    const controller = new AbortController();
    const model: ModelGateway = {
      languageModel: () => {
        throw new Error("the title task does not stream");
      },
      generateText: () => {
        // The answer arrives, and the stop arrives in the same moment.
        controller.abort();
        return Promise.resolve(generated("Late title"));
      },
    };

    const installer = await install(
      new TitleExtension(),
      new Map<string, unknown>([
        [Capabilities.model.id, model],
        [Capabilities.store.id, store],
        [Capabilities.events.id, { write: () => Promise.resolve() }],
        [Capabilities.hooks.id, new HooksManager()],
        [Capabilities.transcript.id, { turns: userTurns }],
        [Capabilities.abortSignal.id, () => controller.signal],
      ])
    );

    await installer.emitTurnCreated();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(titles).toStrictEqual([]);
  });

  test("aborts with the run signal, through its tracked task", async () => {
    const { store, titles } = makeStore("");
    const tracker = new TaskTracker();
    const controller = new AbortController();
    const answer = gate();
    const events: AgentStreamEvent<AgentToolSet>[] = [];
    const model: ModelGateway = {
      languageModel: () => {
        throw new Error("the title task does not stream");
      },
      generateText: async () => {
        await answer.promise;
        return generated("Late title");
      },
    };

    const installer = await install(
      new TitleExtension(),
      new Map<string, unknown>([
        [Capabilities.model.id, model],
        [Capabilities.store.id, store],
        [
          Capabilities.events.id,
          {
            write: (event: AgentStreamEvent<AgentToolSet>) => {
              events.push(event);
              return Promise.resolve();
            },
          },
        ],
        [Capabilities.hooks.id, new HooksManager()],
        [Capabilities.transcript.id, { turns: userTurns }],
        [Capabilities.abortSignal.id, () => controller.signal],
        [Capabilities.tasks.id, tracker.bindLease(() => noLease())],
      ])
    );

    await installer.emitTurnCreated();
    await vi.waitFor(() => {
      expect(tracker.activeCount).toBe(1);
    });

    // The run stops while the title model call is in flight; the answer still
    // arrives after it.
    controller.abort();
    answer.open();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });

    expect(titles).toStrictEqual([]);
    expect(events.map((event) => event.type)).not.toContain(
      "extension.part.end"
    );
  });
});
