import { describe, expect, test } from "vitest";

import { validateProviderSearch } from "../src/lib/provider-search";

describe("provider settings search", () => {
  test("reads add=1 as a request to open the dialog", () => {
    expect(validateProviderSearch({ add: "1" })).toStrictEqual({ add: 1 });
    // The router parses the same address as a number.
    expect(validateProviderSearch({ add: 1 })).toStrictEqual({ add: 1 });
  });

  test("reads a boolean and the word as the same request", () => {
    expect(validateProviderSearch({ add: true })).toStrictEqual({ add: 1 });
    expect(validateProviderSearch({ add: "true" })).toStrictEqual({ add: 1 });
  });

  test("no add key means the screen opens with no dialog", () => {
    expect(validateProviderSearch({})).toStrictEqual({ add: undefined });
  });

  test("a false value means the same as no key", () => {
    expect(validateProviderSearch({ add: "0" })).toStrictEqual({
      add: undefined,
    });
    expect(validateProviderSearch({ add: "false" })).toStrictEqual({
      add: undefined,
    });
  });

  test("drops every key the section does not carry", () => {
    expect(
      validateProviderSearch({ add: "1", unrelated: "dropped" })
    ).toStrictEqual({ add: 1 });
  });
});
