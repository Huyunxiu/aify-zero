import { mergeAttributes, nodePasteRule } from "@tiptap/core";
import Mention from "@tiptap/extension-mention";
import StarterKit from "@tiptap/starter-kit";

import { PROMPT_TAGS } from "./prompt-tag";

/**
 * The StarterKit of a prompt: text and hard breaks only.
 *
 * The editor that writes a question and the transcript that draws it back use
 * this one list, so both accept the same document.
 */
export const PROMPT_STARTER_KIT = StarterKit.configure({
  blockquote: false,
  bold: false,
  bulletList: false,
  code: false,
  codeBlock: false,
  hardBreak: { keepMarks: true },
  heading: false,
  horizontalRule: false,
  italic: false,
  link: false,
  listItem: false,
  listKeymap: false,
  orderedList: false,
  strike: false,
  trailingNode: false,
  underline: false,
});

/**
 * How the mention menu is anchored. The editor adds what the menu offers and
 * how it draws; the anchor stays here, so the transcript and the editor agree.
 */
export const PROMPT_MENTION_SUGGESTION = {
  char: "/",
  offset: { mainAxis: 8 },
  placement: "top-start",
} as const;

/**
 * The mention node of a prompt.
 *
 * A tag is stored as its serialized link (see `prompt-tag.ts`), and
 * `renderText` reads it back, so the text of a draft carries the link and the
 * send does not lose the tag.
 */
export const PromptMention = Mention.extend({
  addPasteRules() {
    // Rebuild mentions from serialized links pasted as plain text, e.g.
    // `[$language](/path/to/SKILL.md)`. Keep the raw link as attrs.id so
    // copying the mention serializes back to the same link.
    return PROMPT_TAGS.map((tagConfig) =>
      nodePasteRule({
        // Mention patterns are sticky for cursor scanning; paste rules need global.
        find: new RegExp(tagConfig.pattern.source, "g"),
        type: this.type,
        getAttributes: (match) => {
          const [link] = match;
          return {
            id: link,
            label: tagConfig.renderLabel(tagConfig.extract(link)),
            type: tagConfig.tag,
            mentionSuggestionChar: "/",
          };
        },
      })
    );
  },
}).configure({
  HTMLAttributes: {
    class: "mention",
  },
  deleteTriggerWithBackspace: true,
  renderHTML({ options, node }) {
    return [
      "span",
      mergeAttributes(options.HTMLAttributes, {
        class: "mention mention-skill",
      }),
      `${node.attrs.mentionSuggestionChar}${node.attrs.label}`,
    ];
  },
  renderText({ node }) {
    return node.attrs.id as string;
  },
  suggestions: [PROMPT_MENTION_SUGGESTION],
});

/** The extensions that read and draw a prompt's text. */
export const PROMPT_TEXT_EXTENSIONS = [PROMPT_STARTER_KIT, PromptMention];
