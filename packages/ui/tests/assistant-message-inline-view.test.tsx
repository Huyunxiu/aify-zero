// @vitest-environment happy-dom
import type {
  AgentAssistantPart,
  AgentAssistantStep,
  AgentToolSet,
} from "@workspace/agent-client";
import type { PluginViewUiRef } from "@workspace/shared/plugin";
import { link } from "@workspace/ui/lib/transport/orpc";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { stepChainTurn } from "../.storybook/fixtures/turn";
import { InlineViewBudgetProvider } from "../src/blocks/plugin-view/inline-view-budget";
import { SubagentOpenerProvider } from "../src/blocks/session/subagent-open";
import { AssistantMessage } from "../src/blocks/transcript/assistant-message";
import "../src/i18n";

const HANDLE = "v-1234abcd";
const uiRef: PluginViewUiRef = {
  snapshotId: "snap-inline",
  viewHandle: HANDLE,
  canonicalId: "@aify/artifacts",
  viewId: "artifact-preview",
  title: "Artifact",
  entry: "ui://aify-artifacts/preview",
  resourceUri: "ui://aify-artifacts/preview",
  trust: "untrusted-content",
  serverKey: "main",
  serverName: "artifacts-main",
  toolName: "present_artifact",
  allowedTools: ["artifact_get", "artifact_export"],
};

function inlineViewTurn() {
  const base = stepChainTurn();
  const last = base.content.at(-1)!;
  const content = base.content.map((step, index) => {
    if (index !== base.content.length - 1 || step.type !== "assistant") {
      return step;
    }
    return {
      ...step,
      content: step.content.map((part) =>
        part.type === "text"
          ? {
              ...part,
              text: `Here is the tracker:\n\n\`\`\`aify-view\n${HANDLE}\n\`\`\``,
            }
          : part
      ),
    };
  });
  const artifactPart = {
    type: "dynamic-tool",
    toolCallId: "call-artifact",
    toolName: "present_artifact",
    state: "output-available",
    input: { key: "habit-tracker" },
    output: {
      output: "Presented interactive Artifact",
      metadata: { uiRef },
    },
  } as unknown as AgentAssistantPart<AgentToolSet>;
  const loadedStep = {
    ...last,
    id: "step-artifact",
    content: [artifactPart],
  } as AgentAssistantStep<AgentToolSet>;
  return { turn: { ...base, content }, loadedStep };
}

describe("AssistantMessage inline view reload", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
  });

  test("loads missing steps once for an unresolved inline view handle", async () => {
    vi.spyOn(link, "call").mockImplementation((path) => {
      if (path.at(-1) === "createRenderTicket") {
        return Promise.resolve({
          ticket: "t-inline",
          renderUrl: "/api/plugin-sandbox/render/t-inline",
          trust: "untrusted-content",
          entry: "ui://aify-artifacts/preview",
          expiresAt: Date.now() + 60_000,
        });
      }
      return Promise.resolve({});
    });
    const { turn, loadedStep } = inlineViewTurn();
    const onLoadTurnSteps = vi.fn<(turnId: string) => void>();
    const root = createRoot(container);
    const renderMessage = (state: {
      readonly steps: readonly {
        readonly stepSeq: number;
        readonly step: AgentAssistantStep<AgentToolSet>;
      }[];
      readonly loaded: boolean;
      readonly hasMore: boolean;
      readonly loading: boolean;
    }) =>
      root.render(
        <SubagentOpenerProvider
          value={{ selectedSubagentSessionId: undefined, select: () => {} }}
        >
          <InlineViewBudgetProvider>
            <AssistantMessage
              onLoadTurnSteps={onLoadTurnSteps}
              turn={turn}
              turnStepState={state}
            />
          </InlineViewBudgetProvider>
        </SubagentOpenerProvider>
      );
    try {
      await act(async () => {
        renderMessage({
          steps: [],
          loaded: false,
          hasMore: true,
          loading: false,
        });
        await new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
      });
      expect(onLoadTurnSteps.mock.calls).toStrictEqual([[turn.id]]);
      expect(container.textContent).toContain(
        "Plugin View unavailable (v-1234abcd)"
      );

      await act(async () => {
        renderMessage({
          steps: [{ stepSeq: 1, step: loadedStep }],
          loaded: true,
          hasMore: false,
          loading: false,
        });
        await new Promise((resolve) => {
          setTimeout(resolve, 10);
        });
      });
      expect(
        container.querySelector('[data-part="inline-view"]')
      ).not.toBeNull();
    } finally {
      await act(() => {
        root.unmount();
        return Promise.resolve();
      });
    }
  });
});
