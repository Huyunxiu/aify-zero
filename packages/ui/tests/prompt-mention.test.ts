import { generateText } from "@tiptap/core";
import { describe, expect, test } from "vitest";

import { PROMPT_TEXT_EXTENSIONS } from "../src/blocks/composer/prompt-mention";
import {
  parseBtwPrompt,
  parseLeadingCommand,
  textToJSONContent,
} from "../src/blocks/composer/prompt-tag";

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

  test("reads a side question from the command menu", () => {
    expect(
      parseBtwPrompt(textOf("[@btw](command://btw) why does it fail?"))
    ).toBe("why does it fail?");
  });

  test("reads a side question typed as raw text", () => {
    expect(parseBtwPrompt("/btw why does it fail?")).toBe("why does it fail?");
  });

  test("a command only counts at the start of the text", () => {
    expect(parseBtwPrompt("why /btw does it fail?")).toBeUndefined();
  });

  test("text that is not a side command is left alone", () => {
    expect(parseBtwPrompt("just a question")).toBeUndefined();
  });

  test("a word that only starts like the command is not one", () => {
    expect(parseBtwPrompt("/btwx question")).toBeUndefined();
  });

  test("the bare command carries an empty prompt", () => {
    expect(parseBtwPrompt("/btw")).toBe("");
  });
});
