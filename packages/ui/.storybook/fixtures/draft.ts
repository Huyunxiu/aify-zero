import { useEffect, useMemo } from "react";

import type { ComposerDraft } from "../../src/blocks/composer/composer-draft";
import { createComposerDraft } from "../../src/blocks/composer/composer-draft";
import { browserDraftPorts } from "../../src/blocks/composer/ports";

/** What a story seeds into the Draft before the reader touches it. */
export type DraftSeed = {
  /** How many image Attachments the Draft holds. */
  readonly attachments?: number;
  /** The text the editor holds. */
  readonly text?: string;
};

const LIMITS = {
  accept: "image/*",
  maxFileSize: 5 * 1024 * 1024,
};

/**
 * An image that needs no file on disk and no request.
 *
 * The colour comes from the index, so several Attachments in one story are
 * easy to tell apart.
 */
function imageFile(index: number): File {
  const hue = (index * 47) % 360;
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120">',
    `<rect width="160" height="120" fill="hsl(${hue} 62% 52%)"/>`,
    `<text x="80" y="70" text-anchor="middle" font-family="sans-serif" font-size="20" fill="white">${index + 1}</text>`,
    "</svg>",
  ].join("");

  return new File([svg], `screenshot-${index + 1}.svg`, {
    type: "image/svg+xml",
  });
}

/** Builds a Draft with the seed already in it. */
export function seededDraft(seed: DraftSeed = {}): ComposerDraft {
  const draft = createComposerDraft({ ...LIMITS, ports: browserDraftPorts });
  const { attachments = 0, text = "" } = seed;

  if (text !== "") {
    draft.setFromEditor({ doc: null, isTextEmpty: false, text });
  }

  if (attachments > 0) {
    draft.add(
      Array.from({ length: attachments }, (_value, index) => imageFile(index))
    );
  }

  return draft;
}

/**
 * Holds one seeded Draft for the life of a story.
 *
 * A story re-renders on an argument change, and a fresh Draft would leak the
 * object URLs of the old one. The seed is the dependency, so a seed change
 * disposes the old Draft and builds the new one.
 */
export function useSeededDraft(seed: DraftSeed = {}): ComposerDraft {
  const { attachments = 0, text = "" } = seed;
  const draft = useMemo(
    () => seededDraft({ attachments, text }),
    [attachments, text]
  );

  useEffect(() => () => draft.dispose(), [draft]);

  return draft;
}
