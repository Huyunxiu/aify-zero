import type * as AiModule from "ai";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { TitleExtension } from "../../src/extensions/builtin/title.js";
import { TaskTracker } from "../../src/extensions/lifecycle.js";
import type {
  GenerateTextRequest,
  GeneratedText,
  ModelGateway,
} from "../../src/kernel/model-gateway.js";
import { ZERO_USAGE } from "../../src/kernel/usage.js";
import { createModelGateway } from "../../src/model/gateway.js";
import { testResolveModel } from "../helpers/model-target.js";
import {
  script,
  stepResult,
  streamTextMock,
} from "../helpers/stream-harness.js";
import { FakeStore, makeAgent, runTurn } from "../helpers/turn-agent.js";

// The turn loop's only model call is `streamText`; the title task goes through
// the injected gateway, so the two do not share a mock.
vi.mock(import("ai"), async (importOriginal) => {
  const actual = await importOriginal<typeof AiModule>();
  return {
    ...actual,
    streamText: vi.fn<
      typeof AiModule.streamText
    >() as unknown as typeof actual.streamText,
  };
});

/** A gate one test opens; the title model call waits on it. */
const gate = () => {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, promise };
};

/** One saved step, with the type the journal carried. */
type SavedStep = { stepId: string; seq: number; status: string; type?: string };

/**
 * A store whose session has no title yet, so the title task runs, and which
 * records the title write and the steps the journal saves.
 */
class TitleStore extends FakeStore {
  readonly titles: string[] = [];
  readonly steps: SavedStep[] = [];

  override async getSessionById() {
    const row = await super.getSessionById();

    return { ...row, title: "" };
  }

  updateSessionById(_sessionId: string, title: string): Promise<number> {
    this.titles.push(title);
    return Promise.resolve(1);
  }

  override saveStep(step: SavedStep): Promise<number> {
    this.steps.push(step);
    return super.saveStep(step);
  }
}

/** A gateway whose title answer one test releases; an abort rejects it. */
const titleGateway = (
  title: GeneratedText,
  answer: Promise<void>,
  onCall?: (request: GenerateTextRequest) => void
): ModelGateway => {
  // The turn loop needs a language model object; `streamText` is the mock. Only
  // the title's one-shot call is replaced here.
  const base = createModelGateway({
    resolve: testResolveModel,
    sessionId: "session-1",
  });

  return {
    languageModel: (ref) => base.languageModel(ref),
    generateText: (_ref, request) =>
      new Promise<GeneratedText>((resolve, reject) => {
        onCall?.(request);
        const signal = request.abortSignal;
        const onAbort = () => {
          reject(new Error("aborted"));
        };
        if (signal?.aborted === true) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        void (async () => {
          try {
            await answer;
            signal?.removeEventListener("abort", onAbort);
            resolve(title);
          } catch {
            onAbort();
          }
        })();
      }),
  };
};

const generated = (text: string): GeneratedText => ({
  text,
  usage: ZERO_USAGE,
  finishReason: "stop",
});

describe("a title generated after its run ended", () => {
  beforeEach(() => {
    streamTextMock.mockReset();
  });

  test("settles the step and delivers the hook after run.end", async () => {
    const store = new TitleStore();
    const tracker = new TaskTracker();
    const answer = gate();
    const gateway = titleGateway(generated("Weather in NYC"), answer.promise);
    const { agent } = makeAgent(store, { gateway, tasks: tracker });
    const heard: string[] = [];
    agent.hooks.on("session_title_generated", (event) => {
      heard.push(event.title);
    });
    await agent.registerExtension(new TitleExtension({ id: "title" }));

    script(stepResult({ text: "Hello." }));

    const { finished } = await runTurn(agent, "hi");
    expect(finished).toStrictEqual(["done"]);

    // The run ended while the title is still in flight, and the agent retires
    // its primary hold. The task keeps the assembly alive.
    await agent.dispose();
    expect(agent.isDisposed).toBeFalsy();
    expect(store.titles).toStrictEqual([]);

    answer.open();

    await vi.waitFor(() => {
      expect(store.titles).toStrictEqual(["Weather in NYC"]);
    });
    expect(heard).toStrictEqual(["Weather in NYC"]);
    // The stream is closed, and the step still settles in storage.
    expect(
      store.steps.some(
        (step) => step.type === "session.title" && step.status === "done"
      )
    ).toBeTruthy();

    // The task released its hold, so the assembly is gone now.
    await vi.waitFor(() => {
      expect(agent.isDisposed).toBeTruthy();
    });
  });

  test("writes nothing when the session is cancelled first", async () => {
    const store = new TitleStore();
    const tracker = new TaskTracker();
    const answer = gate();
    const gateway = titleGateway(generated("Late title"), answer.promise);
    const { agent } = makeAgent(store, { gateway, tasks: tracker });
    const heard: string[] = [];
    agent.hooks.on("session_title_generated", (event) => {
      heard.push(event.title);
    });
    await agent.registerExtension(new TitleExtension({ id: "title" }));

    script(stepResult({ text: "Hello." }));
    await runTurn(agent, "hi");

    // A delete or a shutdown cancels every task of the session.
    await tracker.cancelAll({ close: true });
    answer.open();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });

    expect(store.titles).toStrictEqual([]);
    expect(heard).toStrictEqual([]);
    expect(
      store.steps.some((step) => step.type === "session.title")
    ).toBeFalsy();
  });
});
