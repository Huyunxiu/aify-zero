import { generateText } from "@tiptap/core";
import { describe, expect, test } from "vitest";

import { PROMPT_TEXT_EXTENSIONS } from "../src/blocks/prompt-mention";
import {
  parseLeadingCommand,
  textToJSONContent,
} from "../src/blocks/prompt-tag";

const textOf = (prompt: string) =>
  generateText(textToJSONContent(prompt), PROMPT_TEXT_EXTENSIONS);

describe("the text of a question", () => {
  test("carries a skill tag as its serialized link", () => {
    expect(textOf("[$browser](/skills/browser/SKILL.md) read this")).toBe(
      "[$browser](/skills/browser/SKILL.md) read this"
    );
  });

  test("keeps the surroundings of a tag", () => {
    expect(textOf("use [$browser](/skills/browser/SKILL.md) please")).toBe(
      "use [$browser](/skills/browser/SKILL.md) please"
    );
  });

  test("reads a command back from the start of the text", () => {
    expect(
      parseLeadingCommand(textOf("[@compact](command://compact)"))
    ).toStrictEqual({
      id: "compact",
    });
  });

  test("draws no tag from plain text", () => {
    expect(textOf("just a question")).toBe("just a question");
  });
});
