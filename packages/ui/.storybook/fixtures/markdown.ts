/**
 * The sample text for the markdown and code block stories.
 *
 * A story fixes the text, not the tree. The story runs the shipping pipeline on these
 * strings, so a change to that pipeline shows in the workbench.
 */

/** Markdown reads a fence as three backticks, so one constant spells them. */
const FENCE = "```";

/** A token with no space: a block must scroll it or fold it. */
export const longToken = "placeholder-without-a-single-space-".repeat(4);

/** A comment in Chinese, with an emoji: the monospace font must fall back for it. */
export const cjkComment = "// 中文注释与 emoji 😄 混排，等宽字体必须回退";

/** Joins lines into one fenced block, so a sample reads as the markdown it is. */
const fence = (language: string, lines: readonly string[]): string =>
  [FENCE + language, ...lines, FENCE].join("\n");

/** Prose around a fence that names a language: the header says `tsx`. */
export const codeFence = [
  "The handler now returns the label and the text in one string:",
  fence("tsx", [
    "type Notice = { label: string; text: string };",
    "",
    "export function formatNotice(notice: Notice) {",
    "  return [notice.label, notice.text].join(': ');",
    "}",
  ]),
  "The caller logs the result and does not format it again.",
].join("\n\n");

/** A fence with no language: the header falls back to `text`. */
export const noLanguageFence = [
  "A failure, pasted as it came:",
  fence("", [
    "Error: ENOENT: no such file or directory, open '/tmp/build.log'",
    "    at Object.readFileSync (node:fs:441:3)",
    "    at load (packages/ui/scripts/load.ts:12:20)",
  ]),
].join("\n\n");

/** One paragraph: only the code spans change the weight of the text. */
export const inlineCode = [
  "The workbench reads `packages/ui/src/**/*.stories.tsx`, so a story sits next to the block it shows.",
  "Run `vp run storybook` to open it, and `vp exec tsx scripts/shot-story.ts` to take one screenshot.",
].join(" ");

/** A line past the column: the wrap control decides whether it folds. */
export const longLineFence = [
  "The digest is one token with no space:",
  fence("text", [longToken]),
].join("\n\n");

/** A fence that the turn has not closed yet: the copy button waits for the end. */
export const incompleteFence = [
  "The last line is still arriving:",
  [
    `${FENCE}ts`,
    "export function total(items: number[]) {",
    "  return items.reduce((sum, item) => sum + item, 0);",
  ].join("\n"),
].join("\n\n");

/** A diagram that the chart library draws. */
export const mermaid = [
  "The turn runs one tool call at a time:",
  fence("mermaid", [
    "flowchart TD",
    "  A[Turn] --> B{Tool call}",
    "  B -->|approved| C[Run]",
    "  B -->|declined| D[Stop]",
  ]),
].join("\n\n");

/** A diagram that the chart library rejects: the error keeps the source readable. */
export const mermaidError = [
  "The diagram came in broken:",
  fence("mermaid", ["flowchart TD", "  A[Turn] -->"]),
].join("\n\n");

/** The limits of one block: a long token, 120 lines, Chinese text, and an empty fence. */
export const worstCaseCode = [
  "A long token scrolls and does not break:",
  fence("tsx", [
    `export const marker = "${longToken}";`,
    ...Array.from(
      { length: 120 },
      (_, index) => `export const value${index + 1} = ${index + 1};`
    ),
    "",
    cjkComment,
  ]),
  fence("", []),
  "The empty fence above keeps its own header.",
].join("\n\n");

/** A table that an answer can hold: three columns, three rows, and a code span. */
export const table = [
  "| Field | Type | Note |",
  "| --- | --- | --- |",
  "| `id` | string | Session identifier |",
  "| `state` | string | One of three states |",
  "| `updatedAt` | number | Unix time in milliseconds |",
].join("\n");

/** Eight columns: a cell stays on one line, so the table scrolls sideways. */
export const wideTable = [
  "| Step | Tool | Arguments | Duration | Tokens | Status | Bot | Session |",
  "| --- | --- | --- | --- | --- | --- | --- | --- |",
  "| 1 | read | packages/ui/src/blocks/message.tsx | 12 ms | 1,204 | done | Builder | 6f2c4a1b |",
  "| 2 | edit | packages/ui/src/blocks/markdown-code.tsx | 84 ms | 2,880 | done | Builder | 6f2c4a1b |",
  "| 3 | bash | vp run @workspace/ui#typecheck | 4.2 s | 512 | failed | Builder | 6f2c4a1b |",
].join("\n");

/** Forty rows: the body scrolls inside the block, and the answer keeps its place. */
export const tallTable = [
  "| # | Step | Tool | Status |",
  "| --- | --- | --- | --- |",
  ...Array.from(
    { length: 40 },
    (_, index) => `| ${index + 1} | Read one file | read | done |`
  ),
].join("\n");

/** The limits: a token with no break, Chinese text, an emoji, an empty cell, and alignments. */
export const worstCaseTable = [
  "| Left | Center | Right | Long | Empty |",
  "| :--- | :---: | ---: | --- | --- |",
  `| 10 ms | 42 | 1,204 | ${longToken} | |`,
  "| 中文标签 | 😄 | 3 | packages/ui/src/blocks/markdown-code.tsx | ok |",
  "| | | | | |",
].join("\n");
