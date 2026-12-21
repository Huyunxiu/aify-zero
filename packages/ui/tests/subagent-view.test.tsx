import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type * as I18nextModule from "react-i18next";
import { describe, expect, test, vi } from "vitest";

import type * as BackgroundActivityModule from "../src/blocks/background-activity/context";
import { SubagentView } from "../src/blocks/session-panel/subagent-view";
import type * as TranscriptModule from "../src/blocks/transcript/transcript";
import type * as ToastModule from "../src/components/toast";
import type * as AgentSessionModule from "../src/hooks/use-agent-session";

const captured = vi.hoisted(() => ({
  transcriptProps: undefined as Record<string, unknown> | undefined,
}));

vi.mock(
  import("../src/hooks/use-agent-session"),
  () =>
    ({
      useAgentSession: () => ({
        applyToolApprovalAnswer: vi.fn<() => void>(),
        error: undefined,
        hasMoreTurns: false,
        hydrated: true,
        loadOlderTurns: vi.fn<() => void>(),
        loadTurnSteps: vi.fn<() => void>(),
        loadingOlderTurns: false,
        reloadTranscript: vi.fn<() => void>(),
        subagentStatuses: undefined,
        turnSteps: undefined,
        turnSummaries: undefined,
        turns: [],
      }),
    }) as unknown as typeof AgentSessionModule
);

vi.mock(
  import("../src/blocks/background-activity/context"),
  () =>
    ({
      useOptionalBackgroundActivity: () => {},
    }) as unknown as typeof BackgroundActivityModule
);

vi.mock(
  import("../src/blocks/transcript/transcript"),
  () =>
    ({
      Transcript: (props: Record<string, unknown>) => {
        captured.transcriptProps = props;
        return null;
      },
    }) as unknown as typeof TranscriptModule
);

vi.mock(
  import("../src/components/toast"),
  () =>
    ({
      toast: { error: vi.fn<() => void>() },
    }) as unknown as typeof ToastModule
);

vi.mock(import("react-i18next"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useTranslation: () => ({ t: (key: string) => key }),
  } as unknown as typeof I18nextModule;
});

describe(SubagentView, () => {
  test("passes the subagent sessionId to Transcript for Artifact Strip actions", () => {
    renderToStaticMarkup(createElement(SubagentView, { sessionId: "child-1" }));

    expect(captured.transcriptProps?.sessionId).toBe("child-1");
  });
});
