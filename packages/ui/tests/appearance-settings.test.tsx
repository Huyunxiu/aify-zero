import { i18n } from "@workspace/ui/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import type { BotAvatarStyle } from "../src/lib/bot-avatar-style";

const { themeState } = vi.hoisted(() => ({
  themeState: {
    botAvatarStyle: "facehash" as BotAvatarStyle,
    botAvatarStyles: ["facehash", "oreo"] as const,
    customPalette: {
      accent: "#000000",
      background: "#ffffff",
      contrast: 50,
      mode: "light",
    },
    palette: "system" as const,
    palettes: ["system"] as const,
    resetCustomPalette: () => {},
    resolvedTheme: "light" as const,
    setBotAvatarStyle: () => {},
    setCustomPalette: () => {},
    setPalette: () => {},
    setTheme: () => {},
    theme: "light" as const,
    themes: ["light", "dark", "system"] as const,
  },
}));

vi.mock(import("../src/blocks/theme-provider"), () => ({
  useOptionalTheme: () => themeState,
  useTheme: () => themeState,
}));

const { AppearanceSettings } =
  await import("../src/blocks/settings/appearance-settings");

/** Counts the avatar slots in the preview beside the selector. */
const avatarCount = (html: string) =>
  html.split('data-slot="avatar"').length - 1;

describe("外观设置", () => {
  test("Bot Avatar Style 一行的预览用当前样式画三张脸", () => {
    themeState.botAvatarStyle = "facehash";
    const html = renderToStaticMarkup(<AppearanceSettings />);

    expect(html).toContain("Bot Avatar Style");
    expect(avatarCount(html)).toBe(3);
    expect(html).toContain("data-facehash");
    expect(html).not.toContain('aria-label=""');
  });

  test("两种样式都有标签，名字本身不翻译", () => {
    expect(i18n.t("settings.appearance.botAvatarStyle.facehash")).toBe(
      "Facehash"
    );
    expect(i18n.t("settings.appearance.botAvatarStyle.oreo")).toBe("Oreo");
  });

  test("换成 Oreo 时预览立刻换成 Oreo 的脸", () => {
    themeState.botAvatarStyle = "oreo";
    const html = renderToStaticMarkup(<AppearanceSettings />);

    expect(html).toContain("Flare avatar");
    expect(html).not.toContain("data-facehash");
  });
});
