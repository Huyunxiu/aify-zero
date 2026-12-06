import { describe, expect, test } from "vitest";

import { clampSandbox } from "../src/session/subagent-host";

/** A Bot sandbox choice with the defaults this test does not care about. */
const sandbox = (
  adapter: "inherit" | "host" | "isolated" | "apple-container",
  options: { image?: string; isolateHome?: boolean } = {}
) => ({
  adapter,
  isolateHome: options.isolateHome ?? false,
  ...(options.image === undefined ? {} : { image: options.image }),
});

describe(clampSandbox, () => {
  test("keeps the target Bot's level when the parent is weaker", () => {
    expect(
      clampSandbox(sandbox("host"), sandbox("isolated"), {})
    ).toStrictEqual(sandbox("isolated"));
  });

  test("takes the parent's level when the target Bot is weaker", () => {
    expect(
      clampSandbox(sandbox("isolated"), sandbox("host"), {})
    ).toStrictEqual(sandbox("isolated"));
  });

  test("resolves inherit before comparing", () => {
    expect(
      clampSandbox(sandbox("inherit"), sandbox("host"), {
        AIFY_SANDBOX_ADAPTER: "isolated",
      })
    ).toStrictEqual(sandbox("isolated"));
  });

  test("keeps the target Bot's image and isolated home", () => {
    expect(
      clampSandbox(
        sandbox("host"),
        sandbox("apple-container", { image: "alpine", isolateHome: true }),
        {}
      )
    ).toStrictEqual({
      adapter: "apple-container",
      image: "alpine",
      isolateHome: true,
    });
  });
});
