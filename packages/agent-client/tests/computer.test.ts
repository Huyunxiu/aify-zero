import { describe, expect, test } from "vitest";

import { botSandboxConfigSchema, DEFAULT_BOT_SANDBOX_CONFIG } from "../src/bot";
import {
  ISOLATION_TIER_RANK,
  LOCAL_COMPUTER_ID,
  resolveTargetComputerId,
} from "../src/computer";

describe(resolveTargetComputerId, () => {
  test("follows Project -> explicit choice -> Bot default -> Local Computer precedence", () => {
    expect(
      resolveTargetComputerId({
        projectComputerId: "comp-project",
        requestedComputerId: "comp-explicit",
        botDefaultComputerId: "comp-bot",
      })
    ).toBe("comp-project");

    expect(
      resolveTargetComputerId({
        projectComputerId: null,
        requestedComputerId: "comp-explicit",
        botDefaultComputerId: "comp-bot",
      })
    ).toBe("comp-explicit");

    expect(
      resolveTargetComputerId({
        projectComputerId: null,
        requestedComputerId: null,
        botDefaultComputerId: "comp-bot",
      })
    ).toBe("comp-bot");

    expect(resolveTargetComputerId({})).toBe(LOCAL_COMPUTER_ID);
  });

  test("ignores blank identifiers and falls through to the next level", () => {
    expect(
      resolveTargetComputerId({
        projectComputerId: "   ",
        requestedComputerId: "",
        botDefaultComputerId: "comp-bot",
      })
    ).toBe("comp-bot");
  });
});

describe("isolation tiers and Bot sandbox schema", () => {
  test("ranks tiers monotonically direct < os < container", () => {
    expect(ISOLATION_TIER_RANK.direct).toBeLessThan(ISOLATION_TIER_RANK.os);
    expect(ISOLATION_TIER_RANK.os).toBeLessThan(ISOLATION_TIER_RANK.container);
  });

  test("parses default and explicit BotSandboxConfig and rejects legacy adapter field", () => {
    expect(
      botSandboxConfigSchema.parse(DEFAULT_BOT_SANDBOX_CONFIG)
    ).toStrictEqual({
      defaultComputerId: null,
      isolationTier: "inherit",
      isolateHome: false,
    });

    expect(
      botSandboxConfigSchema.parse({
        defaultComputerId: "comp-mac",
        isolationTier: "container",
        image: "node:22",
        isolateHome: true,
      })
    ).toStrictEqual({
      defaultComputerId: "comp-mac",
      isolationTier: "container",
      image: "node:22",
      isolateHome: true,
    });

    expect(
      botSandboxConfigSchema.safeParse({
        adapter: "apple-container",
        isolateHome: false,
      }).success
    ).toBeFalsy();
  });
});
