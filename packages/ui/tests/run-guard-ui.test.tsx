import { emptyTurnSummary } from "@workspace/agent-client";
import type { TranscriptPage } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import { RunGuardBudgetInput } from "../src/blocks/run-guard-budget-input";
import { SessionStatus } from "../src/blocks/session/session-status";
import { AssistantMessage } from "../src/blocks/transcript/assistant-message";
import "../src/i18n";
import { createSessionClient } from "../src/lib/session/session-client";
import type {
  SessionTransport,
  SessionWriteTransport,
} from "../src/lib/session/session-client";

describe("Run Guard UI seam", () => {
  test("SessionStatus, AssistantMessage, and RunGuardBudgetInput render localized interrupted and invalid states", () => {
    const statusHtml = renderToStaticMarkup(
      <SessionStatus status="interrupted" />
    );
    const messageHtml = renderToStaticMarkup(
      <AssistantMessage
        sessionId="s-1"
        turn={{
          id: "t-1",
          type: "assistant",
          status: "interrupted",
          interruptReason: "budget",
          interruptDetail: "RAW_ENGLISH_SHOULD_NOT_APPEAR",
          createdAt: 100,
          completedAt: 200,
          content: [],
        }}
      />
    );
    const inputHtml = renderToStaticMarkup(
      <RunGuardBudgetInput
        ariaLabel="Budget"
        invalid
        onChange={() => {}}
        value="5"
      />
    );

    expect({
      statusLabel: statusHtml.includes('aria-label="Interrupted"'),
      statusStroke: statusHtml.includes("stroke-warning"),
      messageNotice: messageHtml.includes(
        'data-part="assistant-interrupted-notice"'
      ),
      messageLocalized: messageHtml.includes(
        "Run Guard reached the Equivalent Tokens budget."
      ),
      messageNoRawKernelString: !messageHtml.includes(
        "RAW_ENGLISH_SHOULD_NOT_APPEAR"
      ),
      inputInvalid: inputHtml.includes('aria-invalid="true"'),
    }).toStrictEqual({
      statusLabel: true,
      statusStroke: true,
      messageNotice: true,
      messageLocalized: true,
      messageNoRawKernelString: true,
      inputInvalid: true,
    });
  });

  test("createSessionClient hydrates interrupted turn details and dispatches continueInterrupted", async () => {
    const continueInterrupted = vi.fn<
      SessionWriteTransport["continueInterrupted"]
    >(() => Promise.resolve({ accepted: true }));
    const page: TranscriptPage = {
      hasMore: false,
      subagentStatuses: {},
      items: [
        {
          id: "t-1",
          type: "assistant",
          parentId: null,
          status: "interrupted",
          createdAt: 100,
          completedAt: 200,
          metadata: {},
          detail: {
            interruptReason: "budget",
            interruptDetail:
              "Reached the Equivalent Tokens budget (310k / 300k).",
          },
          summary: emptyTurnSummary(),
          surfacedSteps: [],
        },
      ],
    };

    const transport: SessionTransport = {
      loadTranscript: () => Promise.resolve(page),
      loadTurnSteps: () => Promise.resolve({ steps: [], hasMore: false }),
      openEvents: () => Promise.resolve(undefined),
      write: {
        send: () => Promise.resolve(),
        resume: () => Promise.resolve(),
        continueInterrupted,
        stop: () => Promise.resolve(),
        inbox: {
          list: () => Promise.resolve([]),
          enqueue: () => Promise.reject(new Error("unused")),
          cancel: () => Promise.resolve(),
          clear: () => Promise.resolve(),
        },
      },
    };

    const sessionClient = createSessionClient({
      id: "s-1",
      transport,
      throttleMs: 0,
    });
    sessionClient.start();
    await vi.waitFor(() => {
      expect(sessionClient.isHydrated()).toBeTruthy();
    });

    const [turn] = sessionClient.getTurns();
    expect(turn).toMatchObject({
      status: "interrupted",
      interruptReason: "budget",
      interruptDetail: "Reached the Equivalent Tokens budget (310k / 300k).",
    });

    await sessionClient.continueInterrupted({
      model: { providerId: "p", modelId: "m" },
    });
    expect(continueInterrupted).toHaveBeenCalledWith({
      sessionId: "s-1",
      model: { providerId: "p", modelId: "m" },
    });
    sessionClient.destroy();
  });
});
