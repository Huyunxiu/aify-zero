import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import { BotAvatar, GeneratedBotAvatar } from "../src/blocks/bot-avatar";
import { botAvatarStyleFrom } from "../src/lib/bot-avatar-style";

const { assetUrl } = vi.hoisted(() => ({
  assetUrl: vi.fn<
    (owner: unknown, name: string, token?: number | string) => string
  >(() => "blob:avatar"),
}));

vi.mock(import("../src/lib/asset-url"), () => ({ assetUrl }));

/** Renders the markup without the name, which only the root label carries. */
const withoutLabel = (html: string) => html.replace(/aria-label="[^"]*"/g, "");

describe("Bot 头像", () => {
  test("有上传图片时取的就是那张图片", () => {
    assetUrl.mockClear();

    const html = renderToStaticMarkup(
      <BotAvatar
        avatarPath="face.png"
        botId="bot-1"
        name="Writer"
        version={2}
      />
    );

    expect(assetUrl).toHaveBeenCalledWith(
      { kind: "bot", id: "bot-1" },
      "avatar",
      2
    );
    expect(html).toContain('aria-label="Writer"');
  });

  test("没有上传图片时不取图片", () => {
    assetUrl.mockClear();

    renderToStaticMarkup(<BotAvatar botId="bot-1" name="Writer" />);

    expect(assetUrl).not.toHaveBeenCalled();
  });

  test("没有图片时画 Facehash 的脸", () => {
    const html = renderToStaticMarkup(
      <BotAvatar botId="bot-1" name="Writer" />
    );

    expect(html).toContain("data-facehash");
    expect(html).toMatch(/bg-chart-[1-5]/);
    expect(html).not.toContain("data-facehash-initial");
    expect(html).not.toContain("facehash-blink");
  });

  test("改名不改脸", () => {
    const writer = renderToStaticMarkup(
      <BotAvatar botId="bot-1" name="Writer" />
    );
    const reviewer = renderToStaticMarkup(
      <BotAvatar botId="bot-1" name="Reviewer" />
    );

    expect(withoutLabel(reviewer)).toBe(withoutLabel(writer));
  });
});

describe("生成头像", () => {
  test("同一个 botId 画出同一张脸", () => {
    const first = renderToStaticMarkup(
      <GeneratedBotAvatar botId="bot-1" mode="light" style="facehash" />
    );
    const again = renderToStaticMarkup(
      <GeneratedBotAvatar botId="bot-1" mode="light" style="facehash" />
    );
    const other = renderToStaticMarkup(
      <GeneratedBotAvatar botId="bot-2" mode="light" style="facehash" />
    );

    expect(again).toBe(first);
    expect(other).not.toBe(first);
  });

  test("Oreo 用 flare 形状，并跟着明暗换色", () => {
    const light = renderToStaticMarkup(
      <GeneratedBotAvatar botId="bot-1" mode="light" style="oreo" />
    );
    const dark = renderToStaticMarkup(
      <GeneratedBotAvatar botId="bot-1" mode="dark" style="oreo" />
    );

    expect(light).toContain("<svg");
    expect(light).toContain("Flare avatar");
    expect(dark).toContain("Flare avatar");
    expect(dark).not.toBe(light);
  });

  test("Oreo 也按 botId 选色板", () => {
    const first = renderToStaticMarkup(
      <GeneratedBotAvatar botId="bot-1" mode="light" style="oreo" />
    );
    const other = renderToStaticMarkup(
      <GeneratedBotAvatar botId="bot-2" mode="light" style="oreo" />
    );

    expect(other).not.toBe(first);
  });
});

describe("Bot 头像样式", () => {
  test("没有存过时用 Facehash", () => {
    expect(botAvatarStyleFrom(null)).toBe("facehash");
  });

  test("存的值坏掉时也回落到 Facehash", () => {
    expect(botAvatarStyleFrom("oreo-ish")).toBe("facehash");
  });

  test("存过的 Oreo 照用", () => {
    expect(botAvatarStyleFrom("oreo")).toBe("oreo");
  });
});
