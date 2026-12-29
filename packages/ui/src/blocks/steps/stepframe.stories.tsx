import type { Meta, StoryObj } from "@storybook/react-vite";
import { FilePenIcon } from "@workspace/ui/icons";
import type { ReactNode } from "react";

import {
  AgentStep,
  AgentStepContent,
  AgentStepIcon,
  AgentStepRow,
  AgentStepTitle,
  AgentStepTrigger,
} from "../transcript/chain-of-turn";
import {
  RenderedSection,
  ToolErrorSection,
  ToolSection,
} from "../transcript/tool-panels";
import { StepFrame } from "./shell";

/**
 * The frame a tool step opens: one raised card that repeats the row's facts,
 * then the sections the view supplies.
 *
 * The diff is the section that shows the most: the edit view draws its rows
 * itself, so the frame must let a pre-rendered section through.
 */

const EDIT_INPUT = `{
  "path": "packages/ui/src/blocks/assistant-message.tsx",
  "edits": [{ "oldText": "Worked for", "newText": "Worked on" }]
}`;

const EDIT_OUTPUT = "1 replacement";

/** The diff rows the edit view draws: removed, added, then a context line. */
const EDIT_DIFF_ROWS = [
  { sign: "-", text: '  const title = "Worked for";' },
  { sign: "+", text: '  const title = "Worked on";' },
  { sign: " ", text: "  return <span>{title}</span>;" },
];

const EDIT_DIFF_TEXT = EDIT_DIFF_ROWS.map(
  (row) => `${row.sign}${row.text}`
).join("\n");

const SHELL_INPUT = `{
  "command": "pnpm test --filter @workspace/ui",
  "description": "Run the UI tests"
}`;

const SHELL_OUTPUT = `Test Files  1 failed | 2 passed (3)
     Tests  1 failed | 24 passed (25)
  Duration  4.20s

 FAIL  src/blocks/steps/shell.test.tsx > reads the frame
 AssertionError: expected "read" to be "read a file"`;

const SHELL_ERROR = `Error: process exited with code 1
    at runTool (packages/agent/src/tools/shell.ts:112:11)`;

const JOBS_OUTPUT = `bash-6f1c2a9d  running   pnpm test --filter @workspace/ui
bash-7a21c30e  completed pnpm build`;

/** The edit's diff, drawn the way the edit view draws it. */
const DiffRows = () => (
  <div className="wrap-break-word font-mono text-xs whitespace-pre-wrap">
    {EDIT_DIFF_ROWS.map((row, index) => (
      <div
        key={index}
        className={
          row.sign === "-"
            ? "text-destructive"
            : row.sign === "+"
              ? "text-green-600"
              : "text-muted-foreground"
        }
      >
        {row.sign}
        {row.text}
      </div>
    ))}
  </div>
);

const EditSections = () => (
  <>
    <ToolSection label="Input" language="json" value={EDIT_INPUT} />
    <RenderedSection copyValue={EDIT_DIFF_TEXT} label="Diff">
      <DiffRows />
    </RenderedSection>
    <ToolSection label="Output" language="text" value={EDIT_OUTPUT} />
  </>
);

const FailedSections = () => (
  <>
    <ToolSection label="Input" language="json" value={SHELL_INPUT} />
    <ToolSection label="Output" language="text" value={SHELL_OUTPUT} />
    <ToolErrorSection label="Error" text={SHELL_ERROR} />
  </>
);

const JobsSections = () => (
  <ToolSection label="Output" language="text" value={JOBS_OUTPUT} />
);

/** The column the story draws in: the dialog's own width, without the dialog. */
const Frame = ({ children }: { readonly children: ReactNode }) => (
  <div className="mx-auto w-full max-w-3xl p-8">{children}</div>
);

const meta = {
  title: "Blocks/StepFrame",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

/** An edit: the input, the diff the view draws, and the result. */
export const Edit: Story = {
  render: () => (
    <Frame>
      <StepFrame
        detail="packages/ui/src/blocks/assistant-message.tsx"
        duration="0.8s"
        status="complete"
        summary="1 replacement"
        title="Edit"
      >
        <EditSections />
      </StepFrame>
    </Frame>
  ),
};

/** A failed command: the error is the third section, not the row's word. */
export const FailedCommand: Story = {
  render: () => (
    <Frame>
      <StepFrame
        detail="pnpm test --filter @workspace/ui"
        duration="4.2s"
        status="failed"
        summary="exit 1"
        title="Bash"
      >
        <FailedSections />
      </StepFrame>
    </Frame>
  ),
};

/**
 * A step whose body has no header — the jobs list. The frame puts the summary
 * in the heading's place.
 */
export const Headless: Story = {
  render: () => (
    <Frame>
      <StepFrame duration="1.2s" status="complete" summary="2 jobs">
        <JobsSections />
      </StepFrame>
    </Frame>
  ),
};

/** The edit in the dialog the app actually opens. */
export const InDialog: Story = {
  render: () => (
    <div className="p-8">
      <AgentStep defaultOpen>
        <AgentStepTrigger>
          <AgentStepRow duration="0.8s" status="complete">
            <AgentStepIcon>
              <FilePenIcon />
            </AgentStepIcon>
            <AgentStepTitle>Edit</AgentStepTitle>
          </AgentStepRow>
        </AgentStepTrigger>
        <AgentStepContent>
          <StepFrame
            detail="packages/ui/src/blocks/assistant-message.tsx"
            duration="0.8s"
            status="complete"
            summary="1 replacement"
            title="Edit"
          >
            <EditSections />
          </StepFrame>
        </AgentStepContent>
      </AgentStep>
    </div>
  ),
};
