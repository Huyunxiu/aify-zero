import type {
  MemoryConsolidationRun,
  MemoryFileEntry,
} from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { BotMemoryView } from "../src/blocks/bots/bot-memory-section";
import type { BotMemoryViewProps } from "../src/blocks/bots/bot-memory-section";
import { i18n } from "../src/i18n";

await i18n.changeLanguage("en-US");

const files: MemoryFileEntry[] = [
  { path: "MEMORY.md", kind: "index", bytes: 20, updatedAt: 1 },
  { path: "topics/style.md", kind: "note", bytes: 10, updatedAt: 2 },
];

const done: MemoryConsolidationRun = {
  id: "run-1",
  botId: "bot-1",
  trigger: "manual",
  status: "done",
  watermarkBefore: null,
  watermarkAfter: 1,
  changedFiles: ["topics/style.md"],
  summary: "Merged two style notes.",
  usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
  error: null,
  startedAt: 1_700_000_000_000,
  finishedAt: 1_700_000_001_000,
};

const failed: MemoryConsolidationRun = {
  ...done,
  id: "run-2",
  status: "failed",
  changedFiles: [],
  summary: null,
  error: "provider down",
};

const props = (
  overrides: Partial<BotMemoryViewProps> = {}
): BotMemoryViewProps => ({
  files,
  consolidations: [done, failed],
  activePath: "MEMORY.md",
  draft: "# Memory\n\n- Use tabs.",
  dirty: false,
  busy: false,
  saving: false,
  loadingFiles: false,
  loadingFile: false,
  newPath: "",
  onOpenFile: () => 0,
  onChangeDraft: () => 0,
  onChangeNewPath: () => 0,
  onCreate: () => 0,
  onSave: () => 0,
  onDelete: () => 0,
  onConsolidate: () => 0,
  ...overrides,
});

const render = (overrides: Partial<BotMemoryViewProps> = {}): string =>
  renderToStaticMarkup(<BotMemoryView {...props(overrides)} />);

/**
 * The attributes of the button that contains `label`.
 *
 * The body may hold an icon before the text, so the match walks to the label
 * without crossing the button's end.
 */
const button = (html: string, label: string): string => {
  const match = new RegExp(
    `<button([^>]*)>(?:(?!</button>)[\\s\\S])*?${label}`,
    "u"
  ).exec(html);

  if (match?.[1] === undefined) {
    throw new Error(`No button labelled "${label}" in the panel.`);
  }

  return match[1];
};

/** Whether an attribute string carries the `disabled` attribute itself. */
const isDisabled = (attributes: string): boolean =>
  /(?:^|\s)disabled(?:="")?(?:\s|$)/u.test(attributes);

describe("the Bot Memory panel", () => {
  test("lists MEMORY.md first and names the selected file", () => {
    const html = render();

    expect(html.indexOf("MEMORY.md")).toBeLessThan(
      html.indexOf("topics/style.md")
    );
    expect(html).toContain("# Memory");
    expect(html).toContain("Use tabs.");
  });

  test("disables Save until the draft changes", () => {
    expect(isDisabled(button(render({ dirty: false }), "Save"))).toBeTruthy();
    expect(isDisabled(button(render({ dirty: true }), "Save"))).toBeFalsy();
  });

  test("shows the running pass and blocks a second one", () => {
    const html = render({
      consolidations: [{ ...done, status: "running", summary: null }],
      busy: true,
    });

    expect(html).toContain("Running");
    expect(isDisabled(button(html, "Consolidate Memory"))).toBeTruthy();
  });

  test("shows the summary, changed files, usage, and error of a pass", () => {
    const html = render();

    expect(html).toContain("Merged two style notes.");
    expect(html).toContain("Changed: topics/style.md");
    expect(html).toContain("15 tokens");
    expect(html).toContain("provider down");
  });

  test("marks the editor busy instead of showing the file while it loads", () => {
    const html = render({ loadingFile: true });

    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("Use tabs.");
  });
});
