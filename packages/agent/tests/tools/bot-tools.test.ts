import { describe, expect, test } from "vitest";

import type { BotToolsPort } from "../../src/extensions/capabilities.js";
import { createBotTools } from "../../src/tools/bots.js";

/** The tool contracts only; no case here calls the port. */
const unusedPort: BotToolsPort = {
  list: () => Promise.reject(new Error("not used")),
  get: () => Promise.reject(new Error("not used")),
  create: () => Promise.reject(new Error("not used")),
  update: () => Promise.reject(new Error("not used")),
};

const tools = createBotTools({
  bots: unusedPort,
  approvalPolicy: () => "edit",
});

const parsedBy = (name: string, value: unknown) =>
  (
    (tools[name] as { inputSchema?: unknown }).inputSchema as {
      safeParse: (input: unknown) => { success: boolean };
    }
  ).safeParse(value);

describe("the Bot tool input contracts", () => {
  test("create-bot does not accept Bot management", () => {
    expect(
      parsedBy("create-bot", {
        name: "A Bot",
        toolGroups: { files: false, bots: true },
      }).success
    ).toBeFalsy();
  });

  test("create-bot accepts the writable Tool groups", () => {
    expect(
      parsedBy("create-bot", {
        name: "A Bot",
        toolGroups: { shell: false, jobs: false },
      }).success
    ).toBeTruthy();
  });

  test("update-bot accepts turning Bot management off", () => {
    expect(
      parsedBy("update-bot", { botId: "default", toolGroups: { bots: false } })
        .success
    ).toBeTruthy();
  });
});
