import { describe, expect, test } from "vitest";

import {
  glossaryTerms,
  missingGlossaryTerms,
  newProviderSettingKeys,
  providerStateKeys,
  suggestedTerm,
} from "./provider-glossary.js";

const SOURCE = `
type ThemeProviderState = {
  iconStyle: IconStyle;
  setIconStyle: (iconStyle: IconStyle) => void;
  themeId: ThemeId;
};
`;

describe(providerStateKeys, () => {
  test("reads the properties of the state type", () => {
    expect(providerStateKeys(SOURCE)).toStrictEqual([
      "iconStyle",
      "setIconStyle",
      "themeId",
    ]);
  });

  test("reads an interface", () => {
    expect(
      providerStateKeys("interface ThemeProviderState { iconStyle: IconStyle }")
    ).toStrictEqual(["iconStyle"]);
  });

  test("fails when the state type is not found", () => {
    expect(() =>
      providerStateKeys("type Other = { iconStyle: string }")
    ).toThrow("ThemeProviderState was not found");
  });
});

describe(newProviderSettingKeys, () => {
  test("returns only new settings, not setters", () => {
    const base = "type ThemeProviderState = { themeId: ThemeId; };";
    const current =
      "type ThemeProviderState = { themeId: ThemeId; iconStyle: IconStyle; setIconStyle: (style: IconStyle) => void; };";

    expect(newProviderSettingKeys(base, current)).toStrictEqual(["iconStyle"]);
  });

  test("reads every setting of a new provider", () => {
    expect(newProviderSettingKeys(undefined, SOURCE)).toStrictEqual([
      "iconStyle",
      "themeId",
    ]);
  });
});

describe(glossaryTerms, () => {
  test("reads the bold term headings", () => {
    const glossary = [
      "**Icon Style**:",
      "The ink and fill treatment.",
      "_Avoid_: icon drawing",
      "",
      "**Theme**:",
      "A stylesheet.",
    ].join("\n");

    expect(glossaryTerms(glossary)).toStrictEqual(["Icon Style", "Theme"]);
  });
});

describe(missingGlossaryTerms, () => {
  test("matches a setting to a term after case and plural changes", () => {
    expect(missingGlossaryTerms(["iconStyle"], ["Icon Style"])).toStrictEqual(
      []
    );
  });

  test("reports a setting with no term", () => {
    expect(missingGlossaryTerms(["iconStyle"], ["Theme"])).toStrictEqual([
      "iconStyle",
    ]);
  });

  test("matches a setting that contains a shorter term", () => {
    expect(missingGlossaryTerms(["themeId"], ["Theme"])).toStrictEqual([]);
  });
});

describe(suggestedTerm, () => {
  test("turns a setting name into a glossary heading", () => {
    expect(suggestedTerm("iconStyle")).toBe("Icon Style");
  });
});
