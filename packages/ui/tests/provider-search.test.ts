import { describe, expect, test } from "vitest";

import {
  isAddRequested,
  validateProviderSearch,
} from "../src/lib/provider-search";

describe("provider settings search", () => {
  test("reads add=1 as a request to open the dialog", () => {
    // The address and the router reach this function in different forms.
    const fromAddress = validateProviderSearch({ add: "1" });
    const fromRouter = validateProviderSearch({ add: 1 });

    expect(isAddRequested(fromAddress)).toBeTruthy();
    expect(isAddRequested(fromRouter)).toBeTruthy();
  });

  test("keeps the value the address writes", () => {
    expect(validateProviderSearch({ add: 1 })).toStrictEqual({ add: 1 });
  });

  test("no add key means the screen opens with no dialog", () => {
    expect(isAddRequested(validateProviderSearch({}))).toBeFalsy();
  });

  test("any value other than 1 means the same as no key", () => {
    expect(isAddRequested(validateProviderSearch({ add: "0" }))).toBeFalsy();
    expect(isAddRequested(validateProviderSearch({ add: "true" }))).toBeFalsy();
  });

  test("drops every key the section does not carry", () => {
    expect(
      validateProviderSearch({ add: "1", unrelated: "dropped" })
    ).toStrictEqual({ add: 1 });
  });
});
