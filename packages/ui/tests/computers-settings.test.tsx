import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComputerDetail, ComputerSummary } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { ComputersSettings } from "../src/blocks/settings/computers-settings";
import { AssistantMessage } from "../src/blocks/transcript/assistant-message";
import "../src/i18n";

function renderComputersWithState(
  computers: ComputerSummary[],
  selectedDetail: ComputerDetail
): string {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(["list_computers"], { computers });
  queryClient.setQueryData(["computer_detail", "local"], {
    computer: selectedDetail,
  });

  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <ComputersSettings />
    </QueryClientProvider>
  );
}

describe("ComputersSettings version_mismatch, manual update, and worker_disconnected UI seam", () => {
  test("displays explicit version_mismatch status with both Worker and Brain protocol versions and wires Update now button", () => {
    const mismatchComputer: ComputerDetail = {
      id: "comp-mismatch",
      isLocal: false,
      name: "Future Linux Box",
      transport: "ws",
      status: "version_mismatch",
      os: "linux",
      arch: "x64",
      shells: ["bash"],
      supportedIsolationTiers: ["direct", "os"],
      defaultIsolationTier: "direct",
      protocolVersion: 2,
      serverProtocolVersion: 1,
      workerVersion: null,
      bundleSha256: null,
      canSelfUpdate: false,
      updateAvailable: false,
      lastSeenAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      envKeys: [],
    };

    const updatableComputer: ComputerDetail = {
      id: "comp-updatable",
      isLocal: false,
      name: "Studio Mac",
      transport: "ws",
      status: "online",
      os: "darwin",
      arch: "arm64",
      shells: ["bash"],
      supportedIsolationTiers: ["direct", "os"],
      defaultIsolationTier: "direct",
      protocolVersion: 1,
      serverProtocolVersion: 1,
      workerVersion: "0.2.0",
      bundleSha256: "abcdef1234567890",
      canSelfUpdate: true,
      updateAvailable: true,
      lastSeenAt: 1_700_000_000_000,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      envKeys: [],
    };

    const htmlMismatch = renderComputersWithState(
      [mismatchComputer, updatableComputer],
      mismatchComputer
    );
    const htmlUpdatable = renderComputersWithState(
      [updatableComputer],
      updatableComputer
    );

    const disconnectedTurnHtml = renderToStaticMarkup(
      <AssistantMessage
        sessionId="sess-1"
        turn={{
          id: "turn-disc",
          type: "assistant",
          status: "interrupted",
          interruptReason: "worker_disconnected",
          createdAt: 100,
          completedAt: 200,
          content: [],
        }}
      />
    );

    const mismatchUpdateOpenTag =
      /<button\b([^>]*)>(?:(?!<\/button>).)*Update now<\/button>/u.exec(
        htmlMismatch
      )?.[1] ?? "";
    const updatableUpdateOpenTag =
      /<button\b([^>]*)>(?:(?!<\/button>).)*Update now<\/button>/u.exec(
        htmlUpdatable
      )?.[1] ?? "";

    expect({
      showsMismatchBadge: htmlMismatch.includes("Version mismatch"),
      showsBothVersions: htmlMismatch.includes("Worker v2 / Brain v1"),
      mismatchUpdateDisabled: /\sdisabled=""/u.test(mismatchUpdateOpenTag),
      updatableUpdateEnabled:
        updatableUpdateOpenTag.length > 0 &&
        !/\sdisabled=""/u.test(updatableUpdateOpenTag),
      showsUpdateAvailable: htmlUpdatable.includes("Update available"),
      showsOnlineVersions: htmlUpdatable.includes("Worker v1 / Brain v1"),
      showsBundlePrefix: htmlUpdatable.includes("abcdef12"),
      disconnectedNotice: disconnectedTurnHtml.includes(
        "Remote Computer disconnected past the grace window; run paused."
      ),
    }).toStrictEqual({
      showsMismatchBadge: true,
      showsBothVersions: true,
      mismatchUpdateDisabled: true,
      updatableUpdateEnabled: true,
      showsUpdateAvailable: true,
      showsOnlineVersions: true,
      showsBundlePrefix: true,
      disconnectedNotice: true,
    });
  });
});
