import { describe, expect, test } from "vitest";

import {
  readSideSessionId,
  readSubagentId,
  validateSessionSearch,
} from "../src/lib/session/session-search";

describe("session search", () => {
  test("reads the subagent the panel is showing", () => {
    expect(readSubagentId({ subagent: "child-1" })).toBe("child-1");
  });

  test("no subagent key means none is selected", () => {
    expect(readSubagentId({})).toBeUndefined();
  });

  test("reads the Side Session the panel is showing", () => {
    expect(readSideSessionId({ side: "side-1" })).toBe("side-1");
  });

  test("no side key means none is selected", () => {
    expect(readSideSessionId({})).toBeUndefined();
  });

  test("a session address carries exactly four keys", () => {
    expect(
      validateSessionSearch({
        botId: "bot-1",
        projectId: "project-1",
        side: "side-1",
        subagent: "child-1",
        unrelated: "dropped",
      })
    ).toStrictEqual({
      botId: "bot-1",
      projectId: "project-1",
      side: "side-1",
      subagent: "child-1",
    });
  });

  test("an empty address carries four absent keys", () => {
    expect(validateSessionSearch({})).toStrictEqual({
      botId: undefined,
      projectId: undefined,
      side: undefined,
      subagent: undefined,
    });
  });

  test("an empty or unknown value is not a session", () => {
    expect(readSubagentId({ subagent: "" })).toBeUndefined();
    expect(readSubagentId({ subagent: 42 })).toBeUndefined();
    expect(readSubagentId({ subagent: null })).toBeUndefined();
  });
});
