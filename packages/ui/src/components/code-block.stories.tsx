import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";

import { cjkComment, longToken } from "../../.storybook/fixtures/markdown";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "./code-block";

/** The JSON that a tool call returns: the body a reader copies. */
const SCHEMA = [
  "{",
  '  "name": "aify-zero",',
  '  "version": "0.0.0",',
  '  "scripts": {',
  '    "storybook": "vp run @workspace/ui#storybook",',
  '    "check:stories": "tsx scripts/check-stories.ts"',
  "  }",
  "}",
].join("\n");

/** One line past the column: only the wrap control can fold it. */
const LONG_LINE = `const marker = "${longToken}${longToken}";`;

/** A log that a shell prints as it came: one long line, and no numbers. */
const BUILD_LOG = [
  "$ vp run @workspace/ui#typecheck",
  LONG_LINE,
  "tsc --noEmit",
  "Found 0 errors.",
].join("\n");

/** A failure: the header and the body both report it. */
const STACK_TRACE = [
  "TypeError: Cannot read properties of undefined (reading 'source')",
  "    at MarkdownCode (packages/ui/src/blocks/markdown-code.tsx:159:33)",
  "    at renderWithHooks (react-dom.development.js:15486:18)",
  "    at mountIndeterminateComponent (react-dom.development.js:3213:14)",
].join("\n");

/** The limits: 200 lines, a token with no space, an empty line, and Chinese text. */
const WORST_CASE = [
  LONG_LINE,
  ...Array.from(
    { length: 200 },
    (_, index) => `[${index + 1}] reading packages/ui/src/blocks/message.tsx`
  ),
  "",
  cjkComment,
].join("\n");

/** One line of a change: a line is added, one is removed, one is highlighted. */
const CHANGE_LINES = [
  { text: "export function total(items: number[]) {", variant: "default" },
  { text: "  return items.length;", variant: "removed" },
  {
    text: "  return items.reduce((sum, item) => sum + item, 0);",
    variant: "added",
  },
  { text: "}", variant: "highlighted" },
] as const;

/** What a story controls. */
type CodeBlockStoryArgs = {
  /** What the header says. A reader searches by it. */
  title: string;
  /** The code, one line per newline. */
  code: string;
  /** The number of the first line. */
  startLine: number;
  /** Whether the block numbers its lines. */
  lineNumbers: boolean;
  /** Whether a long line folds instead of scrolling. */
  wrap: boolean;
  /** The surface that the block draws. */
  variant: "default" | "destructive";
};

/**
 * The frame that a story draws in.
 *
 * A long line scrolls sideways and a long body scrolls inside the block. Both depend on
 * the width, so the frame fixes one measure for every story.
 */
const Frame = ({ children }: { readonly children: ReactNode }) => (
  <div className="mx-auto w-full max-w-3xl p-6">{children}</div>
);

const CodeBlockStory = ({
  code,
  lineNumbers,
  startLine,
  title,
  variant,
  wrap,
}: CodeBlockStoryArgs) => (
  <Frame>
    <CodeBlock variant={variant}>
      <CodeBlockHeader>
        <CodeBlockTitle>{title}</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={code} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent
        lineNumbers={lineNumbers}
        startLine={startLine}
        viewportClassName="max-h-96"
        wrap={wrap}
      >
        {code}
      </CodeBlockContent>
    </CodeBlock>
  </Frame>
);

const meta = {
  title: "Components/CodeBlock",
  args: {
    code: SCHEMA,
    lineNumbers: true,
    startLine: 1,
    title: "schema.json",
    variant: "default",
    wrap: false,
  },
  argTypes: {
    code: { control: false },
    startLine: { control: "number" },
    title: { control: "text" },
    variant: { control: "inline-radio", options: ["default", "destructive"] },
    wrap: { control: "boolean" },
  },
  parameters: { layout: "fullscreen" },
  render: (args) => <CodeBlockStory {...args} />,
} satisfies Meta<CodeBlockStoryArgs>;

export default meta;

type Story = StoryObj<typeof meta>;

/** A body with numbers: the header names the file, and the copy takes the body. */
export const Default: Story = {};

/** A long line that folds: the body keeps the width and grows down. */
export const Wrapped: Story = {
  args: { code: BUILD_LOG, title: "build.log", wrap: true },
};

/** A body that starts past line one: the numbers follow the file, not the block. */
export const From100: Story = { args: { startLine: 100 } };

/** A body with no numbers: the reader copies it as it is. */
export const NoLineNumbers: Story = { args: { lineNumbers: false } };

/** A change: one line is added, one is removed, one is highlighted. */
export const LineVariants: Story = {
  render: () => (
    <Frame>
      <CodeBlock>
        <CodeBlockHeader>
          <CodeBlockTitle>markdown-code.tsx</CodeBlockTitle>
          <CodeBlockActions>
            <CodeBlockCopyButton
              value={CHANGE_LINES.map((line) => line.text).join("\n")}
            />
          </CodeBlockActions>
        </CodeBlockHeader>
        <CodeBlockContent lineNumbers viewportClassName="max-h-96">
          {CHANGE_LINES.map((line) => (
            <CodeBlockLine key={line.text} variant={line.variant}>
              {line.text}
            </CodeBlockLine>
          ))}
        </CodeBlockContent>
      </CodeBlock>
    </Frame>
  ),
};

/** A failure: the border, the header, and the text all report it. */
export const Destructive: Story = {
  args: { code: STACK_TRACE, title: "error", variant: "destructive" },
};

/** The limits: 200 lines, a token with no space, an empty line, and Chinese text. */
export const WorstCase: Story = {
  args: { code: WORST_CASE, title: "packages/ui/src/blocks/message.tsx" },
};
