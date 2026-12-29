import { QueryClient, keepPreviousData } from "@tanstack/react-query";
import { describe, expect, test } from "vitest";

import {
  contextBreakdownQueryKey,
  contextBreakdownQueryOptions,
} from "../src/blocks/metrics/context-breakdown-query";

const recordingFetch = (fetches: string[], revisionKey: string) => () => {
  fetches.push(revisionKey);

  return Promise.resolve({ breakdown: null });
};

const buildOptions = (sessionId: string | undefined, usedTokens: number) =>
  contextBreakdownQueryOptions({
    fetch: () => Promise.resolve({ breakdown: null }),
    revisionKey: "turn-1",
    sessionId,
    usedTokens,
  });

describe("the Context Breakdown query", () => {
  test("keeps the session, the occupancy, and the revision in its key", () => {
    const key = contextBreakdownQueryKey("s1", 300, "turn-1");

    expect(key).toStrictEqual(["contextBreakdown", "s1", 300, "turn-1"]);
    expect(contextBreakdownQueryKey("s2", 300, "turn-1")).not.toStrictEqual(
      key
    );
    expect(contextBreakdownQueryKey("s1", 301, "turn-1")).not.toStrictEqual(
      key
    );
    expect(contextBreakdownQueryKey("s1", 300, "turn-2")).not.toStrictEqual(
      key
    );
    expect(contextBreakdownQueryKey(undefined, 300, "turn-1")).toStrictEqual([
      "contextBreakdown",
      "",
      300,
      "turn-1",
    ]);
  });

  test("asks again when a turn settles", async () => {
    const fetches: string[] = [];
    const queryClient = new QueryClient();
    const read = (revisionKey: string) => {
      const { queryFn, queryKey } = contextBreakdownQueryOptions({
        fetch: recordingFetch(fetches, revisionKey),
        revisionKey,
        sessionId: "s1",
        usedTokens: 300,
      });

      return queryClient.fetchQuery({ queryFn, queryKey });
    };

    await read("turn-1");
    expect(fetches).toStrictEqual(["turn-1"]);

    await read("turn-2");
    expect(fetches).toStrictEqual(["turn-1", "turn-2"]);
  });

  test("keeps the old reading while the new one loads", () => {
    // No DOM renderer runs here, so the test pins the placeholder function the
    // body passes to TanStack Query. A drop of it flashes an empty panel.
    const options = contextBreakdownQueryOptions({
      fetch: () => Promise.resolve({ breakdown: null }),
      revisionKey: "turn-1",
      sessionId: "s1",
      usedTokens: 300,
    });

    expect(options.placeholderData).toBe(keepPreviousData);
  });

  test("runs only with a session and a non-zero occupancy", () => {
    expect(buildOptions(undefined, 300).enabled).toBeFalsy();
    expect(buildOptions("s1", 0).enabled).toBeFalsy();
    expect(buildOptions("s1", 300).enabled).toBeTruthy();
  });
});
