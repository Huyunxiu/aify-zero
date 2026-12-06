import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import {
  BotAvatar,
  GeneratedBotAvatar,
  oreoPaletteFor,
  oreoShapeFor,
} from "../src/blocks/bot-avatar";
import { AssistantAvatar, UserAvatar } from "../src/blocks/message-avatar";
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
    expect(html).toMatch(/data-slot="avatar"[^>]*aria-label="Writer"/);
    expect(html).not.toContain("data-facehash-initial");
    expect(html).not.toContain("facehash-blink");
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

    expect(html).toContain("lucide-bot");
    expect(html).not.toContain("data-facehash");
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

  test("Oreo 按 botId 选形状，并跟着明暗换色", () => {
    const light = renderToStaticMarkup(
      <GeneratedBotAvatar botId="bot-1" mode="light" style="oreo" />
    );
    const dark = renderToStaticMarkup(
      <GeneratedBotAvatar botId="bot-1" mode="dark" style="oreo" />
    );
    const shape = oreoShapeFor("bot-1");
    const title = `${shape.charAt(0).toUpperCase()}${shape.slice(1)} avatar`;

    expect(light).toContain("<svg");
    expect(light).toContain(title);
    expect(dark).toContain(title);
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

describe("Oreo 形状", () => {
  test("由 botId 在 flare、nova、jade 里选", () => {
    const picked = ["default", "bot-1", "bot-2", "bot-3", "bot-4"].map(
      oreoShapeFor
    );

    expect(
      picked.every((shape) => ["flare", "nova", "jade"].includes(shape))
    ).toBeTruthy();
    expect(new Set(picked).size).toBeGreaterThan(1);
  });

  test("同一个 botId 永远是同一个形状", () => {
    expect(oreoShapeFor("bot-9")).toBe(oreoShapeFor("bot-9"));
  });
});

describe("Oreo 色板", () => {
  test("默认 Bot 用 blueberry-milk", () => {
    expect(oreoPaletteFor("default").id).toBe("blueberry-milk");
  });

  test("其他 Bot 的色板由 botId 决定", () => {
    const first = oreoPaletteFor("bot-1");
    const again = oreoPaletteFor("bot-1");

    expect(again).toBe(first);
    expect(first.id).not.toBe("");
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
