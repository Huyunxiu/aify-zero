import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import { BotAvatar, GeneratedBotAvatar } from "../src/blocks/bots/bot-avatar";
import { botFaceFor } from "../src/blocks/bots/bot-avatar-face";
import {
  AssistantAvatar,
  UserAvatar,
} from "../src/blocks/transcript/message-avatar";

const { assetUrl } = vi.hoisted(() => ({
  assetUrl: vi.fn<
    (owner: unknown, name: string, token?: number | string) => string
  >(() => "blob:avatar"),
}));

vi.mock(import("../src/lib/asset-url"), () => ({ assetUrl }));

/** Renders the markup without the name, which only the root label carries. */
const withoutLabel = (html: string) => html.replace(/aria-label="[^"]*"/g, "");

/** The title the library gives a shape family, which the markup carries. */
const shapeTitle = (botId: string) => {
  const { shape } = botFaceFor(botId);

  return `${shape.charAt(0).toUpperCase()}${shape.slice(1)} avatar`;
};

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

  test("没有图片时画生成的脸", () => {
    const html = renderToStaticMarkup(
      <BotAvatar botId="bot-1" name="Writer" />
    );

    expect(html).toContain("<svg");
    expect(html).toContain(shapeTitle("bot-1"));
    expect(html).toMatch(/data-slot="avatar"[^>]*aria-label="Writer"/);
  });

  test("生成的脸裁在圆形里", () => {
    const html = renderToStaticMarkup(
      <BotAvatar botId="bot-1" name="Writer" />
    );

    expect(html).toMatch(
      /data-slot="avatar-fallback"[^>]*overflow-hidden rounded-full/
    );
  });

  test("没有名字的头像只是装饰", () => {
    const html = renderToStaticMarkup(<BotAvatar botId="bot-1" />);

    expect(html).toMatch(/data-slot="avatar"[^>]*aria-hidden="true"/);
    expect(html).not.toContain("aria-label");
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

describe("消息头像", () => {
  test("读者自己的头像仍然是一个字母", () => {
    const html = renderToStaticMarkup(<UserAvatar />);

    expect(html).toContain(">U<");
    expect(html).toContain('aria-label="User"');
  });

  test("Bot 元数据到达之前仍是图标", () => {
    const html = renderToStaticMarkup(<AssistantAvatar bot={null} />);

    expect(html).toContain("<svg");
    expect(html).toContain('aria-label="Assistant"');
  });
});

describe("生成头像", () => {
  test("同一个 botId 画出同一张脸", () => {
    const first = renderToStaticMarkup(
      <GeneratedBotAvatar botId="bot-1" mode="light" />
    );
    const again = renderToStaticMarkup(
      <GeneratedBotAvatar botId="bot-1" mode="light" />
    );

    expect(again).toBe(first);
  });

  test("不同 botId 画出不同的脸", () => {
    const first = renderToStaticMarkup(
      <GeneratedBotAvatar botId="bot-1" mode="light" />
    );
    const other = renderToStaticMarkup(
      <GeneratedBotAvatar botId="bot-2" mode="light" />
    );

    expect(other).not.toBe(first);
  });

  test("明暗两种模式用同一张脸、两种配色", () => {
    const light = renderToStaticMarkup(
      <GeneratedBotAvatar botId="bot-1" mode="light" />
    );
    const dark = renderToStaticMarkup(
      <GeneratedBotAvatar botId="bot-1" mode="dark" />
    );

    expect(light).toContain(shapeTitle("bot-1"));
    expect(dark).toContain(shapeTitle("bot-1"));
    expect(dark).not.toBe(light);
  });
});

describe("Bot 的脸", () => {
  test("形状取自 flare、nova、jade", () => {
    const shapes = ["default", "bot-1", "bot-2", "bot-3", "bot-4"].map(
      (botId) => botFaceFor(botId).shape
    );

    expect(
      shapes.every((shape) => ["flare", "nova", "jade"].includes(shape))
    ).toBeTruthy();
    expect(new Set(shapes).size).toBeGreaterThan(1);
  });

  test("默认 Bot 用 blueberry-milk", () => {
    expect(botFaceFor("default").palette.id).toBe("blueberry-milk");
  });

  test("同一个 botId 的色板不变", () => {
    const first = botFaceFor("bot-9");
    const again = botFaceFor("bot-9");

    expect(again.palette.id).toBe(first.palette.id);
  });
});
