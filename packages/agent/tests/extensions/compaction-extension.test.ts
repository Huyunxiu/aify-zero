import { describe, expect, test } from "vitest";

import { CompactionExtension } from "../../src/extensions/builtin/compaction.js";
import { Capabilities } from "../../src/extensions/capabilities.js";
import { ExtensionManager } from "../../src/extensions/manager.js";
import { HooksManager } from "../../src/hooks-manager.js";
import { testModel } from "../helpers/model-target.js";
import { testSandbox } from "../helpers/sandbox.js";
import { scriptedGateway, usage } from "../helpers/scripted-gateway.js";

describe("the default compaction extension", () => {
  test("summarizes through the gateway with the compaction request fields", async () => {
    const gateway = scriptedGateway({
      generateText: () => ({
        text: "Summary.",
        usage: usage(7),
        finishReason: "stop",
      }),
    });
    const manager = new ExtensionManager({
      agent: {
        name: "main",
        sessionId: "s1",
        projectDirs: ["/tmp"],
        sessionDir: "/tmp",
      },
      environment: {
        sessionId: "s1",
        projectDirs: ["/tmp"],
        primaryProjectDir: "/tmp",
        sessionDir: "/tmp",
        sandbox: testSandbox("/tmp", "/tmp"),
      },
      capabilities: new Map([[Capabilities.model.id, gateway]]),
      tools: {},
      registerTool: () => {},
      unregisterTool: () => {},
      hooks: new HooksManager(),
    });
    await manager.add(new CompactionExtension({ id: "compaction" }));

    const strategy = manager.capability(Capabilities.compaction);
    if (strategy === undefined) {
      throw new Error("the compaction extension provided no strategy");
    }
    const { signal } = new AbortController();
    const result = await strategy.summarize(testModel())({
      system: "sys",
      prompt: "prompt",
      maxOutputTokens: 123,
      signal,
    });

    expect(gateway.generateCalls).toHaveLength(1);
    expect(gateway.generateCalls[0]?.ref).toStrictEqual(testModel());
    expect(gateway.generateCalls[0]?.request).toMatchObject({
      system: "sys",
      prompt: "prompt",
      temperature: 0,
      maxOutputTokens: 123,
      abortSignal: signal,
    });
    expect(result).toStrictEqual({
      text: "Summary.",
      finishReason: "stop",
      usage: usage(7),
    });
  });
});
