import { describe, expect, test } from "vitest";

import { isMacPlatformName } from "../src/blocks/shortcuts/platform";

describe("Shortcut platform", () => {
  test("the desktop shell reports darwin on macOS", () => {
    expect(isMacPlatformName("darwin")).toBeTruthy();
  });

  test("a browser reports MacIntel on macOS", () => {
    expect(isMacPlatformName("MacIntel")).toBeTruthy();
  });

  test("Windows and Linux are not macOS", () => {
    expect(isMacPlatformName("win32")).toBeFalsy();
    expect(isMacPlatformName("linux")).toBeFalsy();
    expect(isMacPlatformName("Linux x86_64")).toBeFalsy();
    expect(isMacPlatformName("Win32")).toBeFalsy();
  });

  test("a name that only contains the letters is not macOS", () => {
    expect(isMacPlatformName("Macintosh browser engine")).toBeTruthy();
    expect(isMacPlatformName("x-mac")).toBeFalsy();
  });
});
