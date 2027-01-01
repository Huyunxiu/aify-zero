import type { ModelMessage } from "ai";
import { describe, expect, test } from "vitest";

import {
  acceptsInput,
  hideUnsupportedMedia,
  inputKindOf,
  ModelInputRefusedError,
} from "../../src/model/input-kinds";

function toolResultMessage(
  value: (
    | { type: "text"; text: string }
    | { type: "file"; data: { type: "data"; data: string }; mediaType: string }
  )[]
): ModelMessage {
  return {
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId: "call-1",
        toolName: "read-file",
        output: { type: "content", value },
      },
    ],
  } as ModelMessage;
}

describe("input kinds", () => {
  test("should map a media type to the kind a route declares", () => {
    expect(inputKindOf("image/png")).toBe("image");
    expect(inputKindOf("text/plain")).toBe("text");
    expect(inputKindOf("application/pdf")).toBe("pdf");
  });

  test("should accept only the kinds the route names", () => {
    expect(acceptsInput(["text"], "text/plain")).toBeTruthy();
    expect(acceptsInput(["text"], "image/png")).toBeFalsy();
    expect(acceptsInput(["text", "image"], "image/webp")).toBeTruthy();
    expect(acceptsInput(["text", "image"], "application/pdf")).toBeFalsy();
  });

  test("should name the path and the fix when a route takes no image", () => {
    const error = new ModelInputRefusedError("/tmp/a.png", "image");

    expect(error.message).toContain('cannot read "/tmp/a.png" as image');
    expect(error.message).toContain("does not accept image input");
    expect(error.kind).toBe("image");
  });

  test("should replace an image with a sentence for a text-only route", () => {
    const messages = [
      toolResultMessage([
        { type: "text", text: "<path>a.png</path>" },
        {
          type: "file",
          data: { type: "data", data: "AAAA" },
          mediaType: "image/png",
        },
      ]),
    ];

    const projected = hideUnsupportedMedia(messages, ["text"]);

    const content = projected[0]?.content as { output: { value: unknown[] } }[];
    const [part] = content;
    if (part === undefined) {
      throw new Error("the tool result should still be there");
    }
    expect(part.output.value).toStrictEqual([
      { type: "text", text: "<path>a.png</path>" },
      {
        type: "text",
        text: expect.stringContaining("you did not see its content") as string,
      },
    ]);
  });

  test("should leave the stored history untouched", () => {
    const messages = [
      toolResultMessage([
        {
          type: "file",
          data: { type: "data", data: "AAAA" },
          mediaType: "image/png",
        },
      ]),
    ];

    const projected = hideUnsupportedMedia(messages, ["text"]);

    expect(projected).not.toBe(messages);
    const original = messages[0]?.content as { output: { value: unknown[] } }[];
    expect(original[0]?.output.value).toHaveLength(1);
  });

  test("should leave an image alone when the route takes one", () => {
    const messages = [
      toolResultMessage([
        {
          type: "file",
          data: { type: "data", data: "AAAA" },
          mediaType: "image/png",
        },
      ]),
    ];

    expect(hideUnsupportedMedia(messages, ["text", "image"])).toBe(messages);
  });

  test("should replace an unsupported PDF with a sentence for routes without pdf input", () => {
    const messages = [
      toolResultMessage([
        {
          type: "file",
          data: { type: "data", data: "AAAA" },
          mediaType: "application/pdf",
        },
      ]),
    ];

    const projected = hideUnsupportedMedia(messages, ["text", "image"]);
    const content = projected[0]?.content as { output: { value: unknown[] } }[];
    expect(content[0]?.output.value).toStrictEqual([
      {
        type: "text",
        text: expect.stringContaining("cannot read PDF input") as string,
      },
    ]);
  });

  test("should keep a PDF and hide an image when a route accepts pdf but not image", () => {
    const messages = [
      toolResultMessage([
        {
          type: "file",
          data: { type: "data", data: "AAAA" },
          mediaType: "application/pdf",
        },
        {
          type: "file",
          data: { type: "data", data: "BBBB" },
          mediaType: "image/png",
        },
      ]),
    ];

    const projected = hideUnsupportedMedia(messages, ["text", "pdf"]);
    const content = projected[0]?.content as { output: { value: unknown[] } }[];
    expect(content[0]?.output.value).toStrictEqual([
      {
        type: "file",
        data: { type: "data", data: "AAAA" },
        mediaType: "application/pdf",
      },
      {
        type: "text",
        text: expect.stringContaining("cannot see images") as string,
      },
    ]);
  });

  test("should leave both image and PDF intact when the route accepts both", () => {
    const messages = [
      toolResultMessage([
        {
          type: "file",
          data: { type: "data", data: "AAAA" },
          mediaType: "image/png",
        },
        {
          type: "file",
          data: { type: "data", data: "BBBB" },
          mediaType: "application/pdf",
        },
      ]),
    ];

    expect(hideUnsupportedMedia(messages, ["text", "image", "pdf"])).toBe(
      messages
    );
  });
});
