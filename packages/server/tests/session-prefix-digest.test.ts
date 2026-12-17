import { DEFAULT_BOT_TOOL_GROUPS } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import { buildPromptPrefixDigest } from "../src/session/prefix-digest";
import type { PromptPrefixDigestInput } from "../src/session/prefix-digest";

const base: PromptPrefixDigestInput = {
  model: { providerId: "test-provider", modelId: "test-model" },
  botId: "bot-1",
  instructions: "Follow the rules.",
  timeZone: "UTC",
  approvalPolicy: "edit",
  projectDirs: ["/project"],
  mcpServers: ["mcp-a"],
  toolGroups: DEFAULT_BOT_TOOL_GROUPS,
};

const digestOf = (overrides: Partial<PromptPrefixDigestInput>): string =>
  buildPromptPrefixDigest({ ...base, ...overrides });

describe("the prompt prefix digest", () => {
  test("changes when an upstream host input changes", () => {
    const expected = digestOf({});
    const changed = [
      digestOf({ model: { providerId: "other", modelId: "test-model" } }),
      digestOf({ approvalPolicy: "auto" }),
      digestOf({ instructions: "Use another rule." }),
      digestOf({ timeZone: null }),
      digestOf({ projectDirs: ["/other-project"] }),
      digestOf({ mcpServers: ["mcp-b"] }),
      digestOf({
        toolGroups: { ...DEFAULT_BOT_TOOL_GROUPS, shell: false },
      }),
    ];

    expect(new Set([expected, ...changed]).size).toBe(changed.length + 1);
  });
});
