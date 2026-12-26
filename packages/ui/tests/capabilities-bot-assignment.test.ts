import { describe, expect, test } from "vitest";

import {
  computeNextBotMcpConfig,
  computeNextBotPluginsConfig,
  computeNextBotSkillsConfig,
  isBotUsingGlobalMcp,
  isBotUsingGlobalSkill,
  isBotUsingPlugin,
} from "../src/blocks/capabilities/bot-assignment";

describe("Bot global Skill assignment transitions", () => {
  test("reports usage across all, none, and selected modes", () => {
    expect(
      isBotUsingGlobalSkill({ globalMode: "all", globalNames: [] }, "alpha")
    ).toBeTruthy();
    expect(
      isBotUsingGlobalSkill(
        { globalMode: "none", globalNames: ["alpha"] },
        "alpha"
      )
    ).toBeFalsy();
    expect(
      isBotUsingGlobalSkill(
        { globalMode: "selected", globalNames: ["alpha"] },
        "alpha"
      )
    ).toBeTruthy();
    expect(
      isBotUsingGlobalSkill(
        { globalMode: "selected", globalNames: ["alpha"] },
        "beta"
      )
    ).toBeFalsy();
  });

  test("converts all mode to selected minus the unchecked skill", () => {
    const result = computeNextBotSkillsConfig(
      { globalMode: "all", globalNames: [] },
      "beta",
      false,
      ["gamma", "beta", "alpha"]
    );

    expect(result).toStrictEqual({
      skills: {
        globalMode: "selected",
        globalNames: ["alpha", "gamma"],
      },
      modeChangedFromAll: true,
    });
  });

  test("keeps all mode unchanged when checking an already included skill", () => {
    const result = computeNextBotSkillsConfig(
      { globalMode: "all", globalNames: [] },
      "alpha",
      true,
      ["alpha", "beta"]
    );

    expect(result).toStrictEqual({
      skills: { globalMode: "all", globalNames: [] },
      modeChangedFromAll: false,
    });
  });

  test("converts none mode to selected when checking a skill", () => {
    const result = computeNextBotSkillsConfig(
      { globalMode: "none", globalNames: [] },
      "alpha",
      true,
      ["alpha", "beta"]
    );

    expect(result).toStrictEqual({
      skills: { globalMode: "selected", globalNames: ["alpha"] },
      modeChangedFromAll: false,
    });
  });

  test("adds and removes skills cleanly in selected mode", () => {
    const added = computeNextBotSkillsConfig(
      { globalMode: "selected", globalNames: ["beta"] },
      "alpha",
      true,
      ["alpha", "beta"]
    );
    expect(added).toStrictEqual({
      skills: { globalMode: "selected", globalNames: ["alpha", "beta"] },
      modeChangedFromAll: false,
    });

    const removed = computeNextBotSkillsConfig(
      { globalMode: "selected", globalNames: ["alpha", "beta"] },
      "alpha",
      false,
      ["alpha", "beta"]
    );
    expect(removed).toStrictEqual({
      skills: { globalMode: "selected", globalNames: ["beta"] },
      modeChangedFromAll: false,
    });
  });
});

describe("Bot global MCP assignment transitions", () => {
  test("reports usage across all and selected modes", () => {
    expect(
      isBotUsingGlobalMcp({ globalMode: "all", globalServerIds: [] }, "s1")
    ).toBeTruthy();
    expect(
      isBotUsingGlobalMcp(
        { globalMode: "selected", globalServerIds: ["s1"] },
        "s1"
      )
    ).toBeTruthy();
    expect(
      isBotUsingGlobalMcp(
        { globalMode: "selected", globalServerIds: ["s1"] },
        "s2"
      )
    ).toBeFalsy();
  });

  test("converts all mode to selected minus the unchecked server", () => {
    const result = computeNextBotMcpConfig(
      { globalMode: "all", globalServerIds: [] },
      "s2",
      false,
      ["s1", "s2", "s3"]
    );

    expect(result).toStrictEqual({
      mcp: {
        globalMode: "selected",
        globalServerIds: ["s1", "s3"],
      },
      modeChangedFromAll: true,
    });
  });

  test("adds and removes server ids cleanly in selected mode", () => {
    const added = computeNextBotMcpConfig(
      { globalMode: "selected", globalServerIds: ["s1"] },
      "s2",
      true,
      ["s1", "s2"]
    );
    expect(added).toStrictEqual({
      mcp: { globalMode: "selected", globalServerIds: ["s1", "s2"] },
      modeChangedFromAll: false,
    });

    const removed = computeNextBotMcpConfig(
      { globalMode: "selected", globalServerIds: ["s1", "s2"] },
      "s1",
      false,
      ["s1", "s2"]
    );
    expect(removed).toStrictEqual({
      mcp: { globalMode: "selected", globalServerIds: ["s2"] },
      modeChangedFromAll: false,
    });
  });
});

describe("Bot Plugin assignment transitions", () => {
  test("matches scope-resolver rules for all and selected modes", () => {
    expect(
      isBotUsingPlugin(
        { mode: "all", installIds: [], disabledInstallIds: [] },
        "p1",
        true
      )
    ).toBeTruthy();
    expect(
      isBotUsingPlugin(
        { mode: "all", installIds: [], disabledInstallIds: ["p1"] },
        "p1",
        true
      )
    ).toBeFalsy();
    expect(
      isBotUsingPlugin(
        { mode: "all", installIds: [], disabledInstallIds: [] },
        "p-dep",
        true,
        "dependency"
      )
    ).toBeFalsy();
    expect(
      isBotUsingPlugin(
        { mode: "selected", installIds: ["p2"], disabledInstallIds: [] },
        "p2",
        false
      )
    ).toBeTruthy();
  });

  test("handles missing plugins config and disabledInstallIds precedence over installIds", () => {
    expect(isBotUsingPlugin(undefined, "p1", true)).toBeFalsy();
    expect(
      isBotUsingPlugin(
        { mode: "selected", installIds: ["p2"], disabledInstallIds: ["p2"] },
        "p2",
        false
      )
    ).toBeFalsy();
  });

  test("records per-plugin opt-out in disabledInstallIds without dropping all mode", () => {
    const optOut = computeNextBotPluginsConfig(
      { mode: "all", installIds: [], disabledInstallIds: [] },
      "p1",
      false,
      true
    );
    expect(optOut).toStrictEqual({
      plugins: {
        mode: "all",
        installIds: [],
        disabledInstallIds: ["p1"],
      },
    });

    const reEnable = computeNextBotPluginsConfig(
      optOut.plugins,
      "p1",
      true,
      true
    );
    expect(reEnable).toStrictEqual({
      plugins: {
        mode: "all",
        installIds: [],
        disabledInstallIds: [],
      },
    });
  });
});
