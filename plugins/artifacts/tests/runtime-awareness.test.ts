// @vitest-environment happy-dom
/// <reference lib="dom" />
import { afterEach, describe, expect, test, vi } from "vitest";

import { buildArtifactRuntimeHtml } from "../src/runtime-html";

const ENTRY_HTML = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /></head>
  <body>
    <h1>Visible title</h1>
    <button aria-current="true">Active tab</button>
    <input id="name" aria-label="Name" value="" />
    <input id="password" aria-label="Password" type="password" value="secret" />
    <input id="file" aria-label="Upload" type="file" />
    <input id="hidden" aria-label="Hidden" type="hidden" value="hidden" />
    <div data-agent-secret><input id="token" aria-label="Token" value="token" /></div>
    <div data-agent-hidden><input id="ignored" aria-label="Ignored" value="ignored" /></div>
  </body>
</html>`;

type RuntimeMessage = {
  readonly id?: number;
  readonly method?: string;
  readonly params?: {
    readonly content?: readonly { readonly text?: string }[];
  };
};

function parsePayload(message: RuntimeMessage) {
  return JSON.parse(message.params?.content?.[0]?.text ?? "{}") as unknown;
}

describe("Artifact runtime live awareness", () => {
  afterEach(() => {
    const runtimeWindow = window as unknown as {
      happyDOM?: { settings: { enableJavaScriptEvaluation: boolean } };
    };
    if (runtimeWindow.happyDOM !== undefined) {
      runtimeWindow.happyDOM.settings.enableJavaScriptEvaluation = false;
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  test("collects visible state without secrets, then honors setContext and throttle retry", () => {
    const postMessage = vi
      .spyOn(window, "postMessage")
      .mockImplementation(() => {});
    const html = buildArtifactRuntimeHtml({
      artifactKey: "awareness",
      revision: {
        format: "html",
        runtimeVersion: "test",
        entryPath: "index.html",
        capabilities: [],
      },
      files: [{ path: "index.html", content: ENTRY_HTML }],
    });

    const runtimeWindow = window as unknown as {
      happyDOM?: { settings: { enableJavaScriptEvaluation: boolean } };
    };
    if (runtimeWindow.happyDOM === undefined) {
      throw new Error("The Happy DOM runtime settings are unavailable.");
    }
    runtimeWindow.happyDOM.settings.enableJavaScriptEvaluation = true;
    document.open();
    // oxlint-disable-next-line typescript/no-deprecated -- Run the generated runtime bridge in the test DOM.
    document.write(html);
    document.close();

    const name = document.querySelector("#name");
    const heading = document.querySelector("h1");
    if (!(name instanceof HTMLInputElement) || heading === null) {
      throw new Error("The runtime scene did not mount.");
    }
    Object.defineProperty(name, "offsetParent", {
      configurable: true,
      value: document.body,
    });
    Object.defineProperty(heading, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        bottom: 20,
        height: 20,
        left: 0,
        right: 100,
        top: 0,
        width: 100,
        x: 0,
        y: 0,
      }),
    });

    vi.useFakeTimers();
    name.value = "Ada";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    vi.advanceTimersByTime(400);

    const messages = () =>
      postMessage.mock.calls
        .map((call) => call[0] as RuntimeMessage)
        .filter((message) => message.method === "ui/update-model-context");
    const [first] = messages();
    if (first === undefined) {
      throw new Error("The runtime did not send model context.");
    }

    (
      window as unknown as {
        __aifyReadAgentSnapshot: () => readonly { label: string }[];
      }
    ).__aifyReadAgentSnapshot = () => [{ label: "Snapshot card" }];
    const scheduleContextSync = (
      window as unknown as {
        __aifyScheduleContextSync: () => void;
      }
    ).__aifyScheduleContextSync;
    scheduleContextSync();
    vi.advanceTimersByTime(400);
    const snapshot = messages().at(-1);
    if (snapshot === undefined || snapshot.id === first.id) {
      throw new Error("The agent snapshot was not sent.");
    }
    (
      window as unknown as {
        __aifyReadAgentSnapshot: () => readonly { label: string }[];
      }
    ).__aifyReadAgentSnapshot = () => [{ label: "Snapshot updated" }];
    scheduleContextSync();
    vi.advanceTimersByTime(400);
    const subscribed = messages().at(-1);
    if (subscribed === undefined || subscribed.id === snapshot.id) {
      throw new Error("The subscribed snapshot was not sent.");
    }
    (
      window as unknown as {
        aify: { setContext: (value: unknown) => void };
      }
    ).aify.setContext({ slide: 2 });
    vi.advanceTimersByTime(400);

    const explicit = messages().at(-1);
    if (explicit === undefined) {
      throw new Error("The explicit context was not sent.");
    }

    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          jsonrpc: "2.0",
          id: explicit.id,
          result: { updated: false, throttled: true },
        },
      })
    );
    vi.advanceTimersByTime(600);

    const retried = messages().at(-1);
    if (retried === undefined) {
      throw new Error("The throttled context was not retried.");
    }
    expect({
      messageCount: messages().length,
      firstPayload: parsePayload(first),
      snapshotPayload: parsePayload(snapshot),
      subscribedPayload: parsePayload(subscribed),
      explicitPayload: parsePayload(explicit),
      retryIdChanged: retried.id !== explicit.id,
      retryTextMatches:
        retried.params?.content?.[0]?.text ===
        explicit.params?.content?.[0]?.text,
    }).toStrictEqual({
      messageCount: 5,
      firstPayload: {
        artifact: "awareness",
        visibleHeadings: ["Visible title"],
        active: ["Active tab"],
        controls: [{ label: "Name", value: "Ada" }],
      },
      snapshotPayload: {
        artifact: "awareness",
        components: [{ label: "Snapshot card" }],
      },
      subscribedPayload: {
        artifact: "awareness",
        components: [{ label: "Snapshot updated" }],
      },
      explicitPayload: {
        artifact: "awareness",
        state: { slide: 2 },
      },
      retryIdChanged: true,
      retryTextMatches: true,
    });
  });

  test("the generated React bootstrap registers the agent snapshot and subscribe producer", async () => {
    const html = buildArtifactRuntimeHtml({
      artifactKey: "agent-aware",
      revision: {
        format: "react",
        runtimeVersion: "test",
        entryPath: "App.tsx",
        capabilities: [],
      },
      files: [
        {
          path: "App.tsx",
          content: "export default function App() { return null; }",
        },
      ],
    });
    const moduleScript =
      /<script type="module">([\s\S]*?)<\/script>/u.exec(html)?.[1] ?? "";
    const bootstrap =
      /if \(Object\.hasOwn\(\{[\s\S]*?"@ui-sdk\/react\/agent"\)\) \{[\s\S]*?\.catch\(\(\) => \{\}\);\s*\}/u.exec(
        moduleScript
      )?.[0];
    if (bootstrap === undefined) {
      throw new Error("The generated agent bootstrap is missing.");
    }
    const agentBootstrap = bootstrap.replace(
      'import("@ui-sdk/react/agent")',
      "Promise.resolve(agentModule)"
    );
    const scheduleSync = vi.fn<() => void>();
    const snapshot = vi.fn<() => readonly { label: string }[]>(() => [
      { label: "Agent card" },
    ]);
    let onChange: (() => void) | undefined;
    const subscribe = vi.fn<(callback: () => void) => () => void>(
      (callback) => {
        onChange = callback;
        return () => undefined;
      }
    );
    const createAgent = vi.fn<
      () => { snapshot: typeof snapshot; subscribe: typeof subscribe }
    >(() => ({ snapshot, subscribe }));
    (
      window as unknown as {
        __aifyScheduleContextSync: () => void;
      }
    ).__aifyScheduleContextSync = scheduleSync;

    // oxlint-disable-next-line eslint/no-new-func, typescript/no-implied-eval -- Execute the generated agent bootstrap with a stub module.
    const runBootstrap = new Function("agentModule", agentBootstrap) as (
      agentModule: unknown
    ) => void;
    runBootstrap({ createAgent });
    await Promise.resolve();
    await Promise.resolve();
    onChange?.();
    const readSnapshot = (
      window as unknown as {
        __aifyReadAgentSnapshot?: () => readonly { label: string }[];
      }
    ).__aifyReadAgentSnapshot;

    expect({
      createAgentCalls: createAgent.mock.calls.length,
      subscribeCalls: subscribe.mock.calls.length,
      snapshot: readSnapshot?.(),
      syncCallsAfterChange: scheduleSync.mock.calls.length,
    }).toStrictEqual({
      createAgentCalls: 1,
      subscribeCalls: 1,
      snapshot: [{ label: "Agent card" }],
      syncCallsAfterChange: 1,
    });
  });
});
