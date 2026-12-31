/**
 * The turns, steps, and parts the assistant-message stories draw.
 *
 * Every builder returns plain protocol values, so a story stays offline and
 * needs no mock. The dates are fixed, so one story always shows one duration.
 * A story that must show a turn in progress asks for a start time near now
 * instead; see {@link stepChainTurn}.
 */
import type {
  AgentAssistantPart,
  ApprovalRequestDescriptor,
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentCompactionPart,
  AgentReasoningPart,
  AgentRetryPart,
  AgentTextPart,
  AgentToolSet,
  SessionStatus,
} from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import type { Tool } from "ai";

import type { StepPart } from "../../src/blocks/steps/types";
import type { TurnStepsState } from "../../src/lib/session/session-client";

/** How a turn ended, as a story exposes it in Controls. */
export type TurnStatus = AgentAssistantTurn<AgentToolSet>["status"];

/** The part type of one known tool. */
type StaticPartOf<NAME extends keyof AgentToolSet> = Extract<
  AgentAssistantPart<AgentToolSet>,
  { type: `tool-${NAME}` }
>;

/** The input and output types of one known tool. */
type ToolSignature<NAME extends keyof AgentToolSet> =
  AgentToolSet[NAME] extends Tool<infer INPUT, infer OUTPUT>
    ? { input: INPUT; output: OUTPUT }
    : never;

/** The model every fixture names. It is a real reference, so a header reads true. */
const MODEL = "deepseek-v4";
const PROVIDER = "deepseek";

/** One recorded request, shared: a request holds no per-step fact a story shows. */
const REQUEST = unrecordedRequestOf(MODEL, { providerId: PROVIDER });

/** The start of the first fixture turn, in epoch ms. */
const START = Date.UTC(2026, 11, 11, 9, 30, 0);

/** A moment inside a fixture turn, in seconds after its start. */
const at = (seconds: number): number => START + seconds * 1000;

/**
 * The tool part of a call that finished well.
 *
 * The cast is the one TypeScript cannot do for a tool named by a type
 * parameter: the input and output are checked against the tool, so only the
 * discriminant template is asserted.
 */
function finishedToolPart<NAME extends keyof AgentToolSet>(
  name: NAME,
  input: ToolSignature<NAME>["input"],
  output: ToolSignature<NAME>["output"],
  callId = `call-${name}`
): StaticPartOf<NAME> {
  return {
    type: `tool-${name}`,
    toolCallId: callId,
    rawInput: JSON.stringify(input),
    state: "output-available",
    input,
    output,
  } as StaticPartOf<NAME>;
}

/**
 * The tool part of a call that failed before it produced anything.
 *
 * The heaviest tools answer with a whole Bot or a whole catalogue. A story that
 * draws their failure needs no such value, and this builder is how it says so.
 */
function failedToolPart<NAME extends keyof AgentToolSet>(
  name: NAME,
  errorText: string,
  input?: ToolSignature<NAME>["input"],
  callId = `call-${name}-failed`
): StaticPartOf<NAME> {
  return {
    type: `tool-${name}`,
    toolCallId: callId,
    rawInput: input === undefined ? "" : JSON.stringify(input),
    state: "output-error",
    input,
    errorText,
  } as StaticPartOf<NAME>;
}

/** A question the turn stopped to ask. */
function heldToolPart<NAME extends keyof AgentToolSet>(
  name: NAME,
  input: ToolSignature<NAME>["input"],
  offer: {
    descriptor?: ApprovalRequestDescriptor;
    requestReason?: string;
  } = {}
): StaticPartOf<NAME> {
  const { descriptor, requestReason } = offer;
  const callId = `call-${name}-held`;

  return {
    type: `tool-${name}`,
    toolCallId: callId,
    rawInput: JSON.stringify(input),
    state: "approval-requested",
    input,
    approval: {
      id: `approval-${callId}`,
      createdAt: at(2),
      ...(descriptor === undefined ? {} : { descriptor }),
      ...(requestReason === undefined ? {} : { requestReason }),
    },
  } as StaticPartOf<NAME>;
}

const reasoning = (text: string): AgentReasoningPart => ({
  type: "reasoning",
  text,
  state: "done",
  createdAt: at(0),
  completedAt: at(3),
});

const retry: AgentRetryPart = {
  type: "retry",
  index: 1,
  maxRetries: 3,
  reason: "503 Service Unavailable from the provider",
  createdAt: at(4),
};

const note = (text: string, offset = 5): AgentTextPart => ({
  type: "text",
  text,
  state: "done",
  createdAt: at(offset),
  completedAt: at(offset) + 1000,
});

const compaction: AgentCompactionPart = {
  type: "compaction",
  id: "compaction-1",
  state: "done",
  createdAt: at(6),
  completedAt: at(9),
  record: {
    version: 1,
    id: "compaction-1",
    trigger: "pressure",
    summary:
      "The reader asked for a story of the step chain; the chain is the subject.",
    tokensBefore: 96_400,
    tokensAfter: 18_200,
    shadowedTokens: 78_200,
    shadowedTurns: 14,
    shadowedSteps: 31,
    model: MODEL,
    createdAt: at(6),
  },
};

const JOB = {
  id: "bash-6f1c2a9d",
  kind: "bash",
  label: "pnpm test",
  status: "completed" as const,
  startedAt: at(7),
  finishedAt: at(11),
};

/**
 * A shell output the row and its dialog must survive: many lines, one of them
 * far wider than any column.
 */
const LONG_OUTPUT = [
  " RUN  v3.2.4 /home/ubuntu/aify-zero",
  " ✓ packages/ui/tests/assistant-message-fixtures.test.ts (2 tests) 6ms",
  " ✓ packages/ui/tests/assistant-message-fork.test.tsx (10 tests) 165ms",
  " ✓ packages/ui/tests/activity-rows.test.tsx (2 tests) 34ms",
  " ✓ packages/ui/tests/steps/create-subagent.test.tsx (2 tests) 26ms",
  " ✓ packages/ui/tests/context-breakdown.test.tsx (11 tests) 84ms",
  " ✓ packages/ui/tests/turn-usage.test.tsx (6 tests) 41ms",
  " ✓ packages/ui/tests/session-outline.test.ts (9 tests) 12ms",
  "   ↓ a case the machine skips: this environment has no browser",
  " ✓ packages/ui/tests/session-client.test.ts (48 tests) 210ms",
  " ✓ packages/ui/tests/output-throughput.test.ts (4 tests) 9ms",
  " Test Files  9 passed (9)",
  "      Tests  94 passed | 1 skipped (95)",
  "   Duration  1.42s (transform 859ms, setup 0ms, import 2.00s, tests 1.12s)",
  " A single line that is wider than the column it lands in, because a log line can name every file the run touched: packages/ui/src/blocks/assistant-message.tsx packages/ui/src/blocks/assistant-entries.ts packages/ui/src/blocks/steps/registry.tsx",
].join("\n");

const filePart = () =>
  finishedToolPart(
    "read-file",
    { path: "packages/ui/src/blocks/assistant-message.tsx" },
    {
      code: "ok",
      output: "read 477 lines",
      metadata: {
        type: "file",
        filepath: "packages/ui/src/blocks/assistant-message.tsx",
        mime: "text/tsx",
        text: "export const AssistantMessage = ...",
        truncated: false,
        limit: 2000,
        offset: 1,
        totalLines: 477,
      },
    }
  );

const longPathPart = () =>
  finishedToolPart(
    "read-file",
    {
      path: "packages/ui/src/blocks/session-panel/tabs/review/very-long-directory-name/the-longest-file-name-in-the-repository.tsx",
    },
    {
      code: "ok",
      output: "read 12 lines",
      metadata: {
        type: "file",
        filepath:
          "packages/ui/src/blocks/session-panel/tabs/review/very-long-directory-name/the-longest-file-name-in-the-repository.tsx",
        mime: "text/tsx",
        text: "// a file whose path is wider than the row",
        truncated: false,
        limit: 2000,
        offset: 1,
        totalLines: 12,
      },
    },
    "call-read-file-long"
  );

const emptyResultPart = () =>
  finishedToolPart(
    "glob",
    { pattern: "packages/ui/src/**/*.stories.tsx", path: "./docs", limit: 100 },
    {
      code: "ok",
      output: "No file matches the pattern.",
      metadata: {
        count: 0,
        path: "./docs",
        truncatedByBytes: false,
        truncatedByLines: false,
        exitCode: 0,
      },
    }
  );

const errorPart = () =>
  finishedToolPart(
    "grep",
    {
      pattern: "[unterminated",
      context: 2,
      ignoreCase: false,
      limit: 100,
      literal: false,
    },
    {
      code: "error",
      output: "",
      message: "grep: Unmatched [ or [^",
      metadata: {
        matchCount: 0,
        path: ".",
        truncatedByBytes: false,
        truncatedByLines: false,
        exitCode: 2,
      },
    }
  );

/**
 * One part per step view the registry draws, in reading order.
 *
 * The coverage test compares this list with the registry, so a new view cannot
 * join the chain without a part here.
 */
export const everyStepParts = (): StepPart[] => [
  reasoning(
    "The chain hides the answer text, keeps every other part inside it, and shows the subagent cards below the header."
  ),
  retry,
  note(
    "A note the reader sees inside the chain, not as the answer. 中文也要在窄栏里正常换行。"
  ),
  compaction,
  filePart(),
  longPathPart(),
  emptyResultPart(),
  errorPart(),
  finishedToolPart(
    "write-file",
    { path: "packages/ui/src/blocks/story.tsx", content: "export {};\n" },
    {
      code: "ok",
      output: "wrote 1 line",
      metadata: {
        filepath: "packages/ui/src/blocks/story.tsx",
        created: true,
        bytes: 11,
        lines: 1,
      },
    }
  ),
  finishedToolPart(
    "edit-file",
    {
      path: "packages/ui/src/blocks/assistant-message.tsx",
      edits: [{ oldText: "Worked for", newText: "Worked on" }],
    },
    {
      code: "ok",
      output: "1 replacement",
      metadata: {
        filepath: "packages/ui/src/blocks/assistant-message.tsx",
        replacements: 1,
        linesAdded: 1,
        linesRemoved: 1,
        diff: "-  Worked for\n+  Worked on\n",
        firstChangedLine: 288,
      },
    }
  ),
  finishedToolPart(
    "delete-file",
    { path: "packages/ui/src/blocks/old-story.tsx", recursive: false },
    {
      code: "ok",
      output: "deleted 1 file",
      metadata: {
        filepath: "packages/ui/src/blocks/old-story.tsx",
        kind: "file",
      },
    }
  ),
  finishedToolPart(
    "bash",
    {
      command: "pnpm test --filter @workspace/ui",
      description: "Run the UI tests",
      timeout: 120_000,
    },
    {
      code: "ok",
      output: "Test Files  1 passed (1)\n     Tests  2 passed (2)",
      metadata: {
        kind: "foreground",
        exitCode: 0,
        signal: null,
        timeout: false,
        aborted: false,
        timeoutMs: 120_000,
        durationMs: 4200,
        truncated: false,
      },
    }
  ),
  finishedToolPart(
    "bash",
    {
      command: "pnpm --filter @workspace/ui test --reporter=verbose",
      description: "Run every UI test with the verbose reporter",
      timeout: 300_000,
    },
    {
      code: "ok",
      output: LONG_OUTPUT,
      metadata: {
        kind: "foreground",
        exitCode: 0,
        signal: null,
        timeout: false,
        aborted: false,
        timeoutMs: 300_000,
        durationMs: 96_000,
        truncated: true,
        spillPath: "/tmp/aify-zero-bash-4d2e9f/verbose.log",
      },
    },
    "call-bash-verbose"
  ),
  finishedToolPart(
    "powershell",
    {
      command: "Get-ChildItem -Recurse | Measure-Object",
      description: "Count the files",
      timeout: 30_000,
    },
    {
      code: "ok",
      output: "Count : 463",
      metadata: {
        kind: "foreground",
        exitCode: 0,
        signal: null,
        timeout: false,
        aborted: false,
        timeoutMs: 30_000,
        durationMs: 900,
        truncated: false,
      },
    }
  ),
  finishedToolPart(
    "web-fetch",
    { url: "https://storybook.js.org/docs", format: "markdown" },
    {
      code: "ok",
      output: "# Storybook\n\nStorybook is a frontend workshop.",
      metadata: {
        title: "Storybook",
        url: "https://storybook.js.org/docs",
        contentType: "text/html",
        truncated: false,
      },
    }
  ),
  finishedToolPart(
    "load-skill",
    { skill: "grilling" },
    {
      code: "ok",
      output:
        "# Grilling\n\nInterview the user until you share one understanding.",
      metadata: {
        type: "file",
        filepath: ".agents/skills/grilling/SKILL.md",
        mime: "text/markdown",
        text: "# Grilling",
        truncated: false,
        limit: 2000,
        offset: 1,
        totalLines: 42,
      },
    }
  ),
  finishedToolPart(
    "list-bots",
    {},
    {
      code: "ok",
      output: "2 Bots",
      metadata: { bots: [] },
    }
  ),
  failedToolPart("get-bot", "No Bot has this id."),
  failedToolPart("create-bot", "A Bot with this name exists."),
  failedToolPart("update-bot", "The Bot is read-only."),
  finishedToolPart(
    "job-list",
    {},
    {
      code: "ok",
      output: "2 jobs",
      metadata: { count: 2 },
    }
  ),
  finishedToolPart(
    "job-output",
    { jobId: JOB.id },
    {
      code: "ok",
      output: "Test Files  1 passed (1)",
      metadata: { job: JOB },
    }
  ),
  finishedToolPart(
    "job-kill",
    { jobId: JOB.id, reason: "The reader stopped it" },
    {
      code: "ok",
      output: "cancellation requested",
      metadata: { outcome: "cancellation-requested", job: JOB },
    }
  ),
  finishedToolPart(
    "questionnaire",
    {
      title: "Pick a story scope",
      questions: [
        {
          choices: [
            { label: "Chain only", value: "chain" },
            { label: "The whole message", value: "message" },
          ],
          description: "Which surface should the story mount?",
          id: "scope",
          prompt: "What does the story draw?",
        },
      ],
    },
    {
      code: "ok",
      output: "1 of 1 answered",
      metadata: {
        status: "submitted",
        title: "Pick a story scope",
        total: 1,
        answered: 1,
        answers: { scope: ["message"] },
      },
    }
  ),
  finishedToolPart(
    "create-subagent",
    {
      subagent_type: "explore",
      description: "Map the transcript render path",
      prompt: "Find the block that draws one assistant turn.",
    },
    {
      code: "ok",
      output: "Subagent started",
      metadata: {
        status: "running",
        sessionId: "child-1",
        name: "explore-1",
      },
    }
  ),
  finishedToolPart(
    "task",
    {
      subagent_type: "explore",
      description: "An older call under the old name",
      prompt: "Read the transcript block.",
    },
    {
      code: "ok",
      output: "Report",
      metadata: { status: "done", sessionId: "child-legacy" },
    }
  ),
  finishedToolPart(
    "list-agents",
    {},
    {
      code: "ok",
      output: "1 running",
      metadata: {
        running: 1,
        limit: 10,
        agents: [
          {
            name: "explore-1",
            sessionId: "child-1",
            kind: "subagent",
            subagentType: "explore",
            status: "running",
            runningMs: 12_000,
          },
        ],
      },
    }
  ),
  finishedToolPart(
    "send-message",
    { name: "explore-1", text: "Also read the story." },
    {
      code: "ok",
      output: "queued",
      metadata: { name: "explore-1", handoff: "queued" },
    }
  ),
  finishedToolPart(
    "stop-agent",
    { name: "explore-1" },
    {
      code: "ok",
      output: "stopped",
      metadata: { name: "explore-1", stopped: true, dropped: 0 },
    }
  ),
  finishedToolPart(
    "memory-list",
    {},
    {
      code: "ok",
      output: {
        files: [
          {
            scope: "bot",
            scopeId: "bot-1",
            path: "notes/one.md",
            kind: "note",
            bytes: 18,
          },
        ],
      },
      metadata: { count: 1 },
    }
  ),
  finishedToolPart(
    "memory-read",
    { path: "notes/one.md" },
    {
      code: "ok",
      output: "# One\n\nThe note body.",
      metadata: {
        scope: "bot",
        path: "notes/one.md",
        offset: 0,
        limit: 200,
        totalLines: 3,
        truncated: false,
        bytes: 18,
      },
    }
  ),
  finishedToolPart(
    "memory-write",
    { path: "notes/two.md", content: "Two." },
    {
      code: "ok",
      output: "wrote 1 line",
      metadata: {
        scope: "bot",
        path: "notes/two.md",
        created: true,
        bytes: 4,
        lines: 1,
      },
    }
  ),
  finishedToolPart(
    "memory-edit",
    { path: "notes/one.md", oldText: "one", newText: "1" },
    {
      code: "ok",
      output: "1 replacement",
      metadata: {
        scope: "bot",
        path: "notes/one.md",
        replacements: 1,
        bytes: 18,
      },
    }
  ),
  finishedToolPart(
    "memory-delete",
    { path: "notes/two.md", reason: "It said nothing new" },
    {
      code: "ok",
      output: "removed",
      metadata: { scope: "bot", path: "notes/two.md", removed: true },
    }
  ),
  finishedToolPart(
    "search-transcripts",
    { query: "step chain" },
    {
      code: "ok",
      output: {
        hits: [
          {
            sessionId: "session-1",
            title: "One story for the chain",
            at: at(7),
            role: "assistant",
            snippet: "The chain now has a story.",
          },
        ],
        total: 1,
      },
      metadata: { count: 1, total: 1 },
    }
  ),
  finishedToolPart(
    "read-transcript",
    { sessionId: "session-1" },
    {
      code: "ok",
      output: {
        title: "One story for the chain",
        turns: [
          {
            turnId: "turn-1",
            role: "assistant",
            at: at(7),
            text: "The chain now has a story.",
          },
        ],
        total: 12,
        nextOffset: null,
      },
      metadata: { sessionId: "session-1", offset: 0, limit: 20, total: 12 },
    }
  ),
  finishedToolPart(
    "search-tools",
    { query: "github", limit: 5 },
    {
      code: "ok",
      output: {
        results: [
          {
            tool: "mcp__github__search",
            description: "Search the issues of one repository.",
            signature: "search(query: string)",
          },
        ],
        catalogSize: 120,
        remaining: 119,
      },
    }
  ),
  finishedToolPart(
    "present-deliverable",
    {
      key: "story-preview",
      title: "Story Preview",
      paths: ["dist/index.html"],
    },
    {
      code: "ok",
      output:
        'Presented deliverable "story-preview" (v1, document, 1 file(s), 1.2 KB).',
      metadata: {
        deliverable: {
          deliverableId: "dlv-fixture-1",
          key: "story-preview",
          revisionNumber: 1,
          title: "Story Preview",
          kind: "document",
        },
      },
    }
  ),
  finishedToolPart(
    "call-tool",
    { name: "mcp__github__search", input: { q: "step chain" } },
    {
      code: "ok",
      output: "3 results",
    }
  ),
  finishedToolPart(
    "trace-overview",
    {},
    {
      code: "ok",
      output: { recentSessions: [] },
    }
  ),
  finishedToolPart(
    "trace-query",
    { kinds: ["tool"], limit: 10 },
    {
      code: "ok",
      output: { spans: [], totalCount: 0, hasMore: false },
    }
  ),
  finishedToolPart(
    "trace-inspect",
    { spanId: "span-fixture-1" },
    {
      code: "ok",
      output: {
        span: {
          spanId: "span-fixture-1",
          traceId: "00000000000000000000000000000001",
          parentSpanId: null,
          sessionId: "session-1",
          rootSessionId: "session-1",
          kind: "tool",
          name: "read-file",
          status: "done",
          startedAt: at(7),
          endedAt: at(7) + 42,
          durationMs: 42,
          waitMs: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
          eventSeq: 1,
        },
      },
    }
  ),
  {
    type: "dynamic-tool",
    toolName: "mcp__github__get_issue",
    toolCallId: "call-dynamic",
    rawInput: '{"issue":"AIFY0-259"}',
    state: "output-available",
    input: { issue: "AIFY0-259" },
    output: { title: "A story for the step chain" },
  } satisfies AgentAssistantPart<AgentToolSet>,
  {
    type: "extension",
    id: "ext-fixture-1",
    pluginId: "acme.pr-review",
    kind: "review-card",
    version: 1,
    state: "done",
    visibility: "visible",
    data: { findings: 1 },
    fallback: { title: "PR Review", text: "1 finding in auth.ts" },
    createdAt: at(8),
    completedAt: at(9),
  } satisfies AgentAssistantPart<AgentToolSet>,
];

/** A step that holds parts, already finished. */
const stepOf = (
  id: string,
  parts: AgentAssistantPart<AgentToolSet>[],
  offset = 0
): AgentAssistantStep<AgentToolSet> => ({
  id,
  type: "assistant",
  createdAt: at(offset),
  completedAt: at(offset) + 3000,
  status: "done",
  content: parts,
  request: REQUEST,
});

/**
 * The tokens one settled call spent.
 *
 * The cache and the reasoning split are part of the record, so the fixture
 * keeps them: a usage without them would draw a Popover with three rows where
 * the block draws six.
 */
const USAGE = {
  inputTokens: 12_400,
  outputTokens: 860,
  totalTokens: 13_260,
  cachedInputTokens: 9000,
  inputTokenDetails: {
    noCacheTokens: 3400,
    cacheReadTokens: 9000,
    cacheWriteTokens: 0,
  },
  outputTokenDetails: { textTokens: 760, reasoningTokens: 100 },
};

/** The times the same call reported, for the performance section. */
const PERFORMANCE = {
  durationMs: 12_400,
  modelTimeMs: 9100,
  toolTimeMs: 1200,
  timeToFirstOutputMs: 640,
  outputStreamMs: 7800,
  outputTokensPerSecond: 110,
  stepCount: 2,
  model: "deepseek-v4",
};

/** A turn built from steps, with the status a story asked for. */
function turnOf(
  steps: AgentAssistantTurn<AgentToolSet>["content"],
  options: {
    id: string;
    status: TurnStatus;
    startedAt: number;
    usage: boolean;
    performance: boolean;
  }
): AgentAssistantTurn<AgentToolSet> {
  const { id, status, startedAt, usage, performance } = options;
  const running = status === "streaming";

  return {
    id,
    type: "assistant",
    createdAt: startedAt,
    ...(running ? {} : { completedAt: startedAt + 12_400 }),
    status,
    content: steps,
    ...(usage ? { usage: USAGE } : {}),
    ...(performance ? { performance: PERFORMANCE } : {}),
  } as AgentAssistantTurn<AgentToolSet>;
}

/** The parts of a turn that did real work before it answered. */
const WORK_PARTS = (): AgentAssistantPart<AgentToolSet>[] => [
  reasoning(
    "The reader asked for a story of the step chain. Read the block, then write one turn per state."
  ),
  filePart(),
  finishedToolPart(
    "bash",
    {
      command: "libreoffice --version",
      description: "Ask which office suite is installed",
      timeout: 10_000,
    },
    {
      code: "ok",
      output: "LibreOffice 24.8.4.2",
      metadata: {
        kind: "foreground",
        exitCode: 0,
        signal: null,
        timeout: false,
        aborted: false,
        timeoutMs: 10_000,
        durationMs: 1200,
        truncated: false,
      },
    }
  ),
];

const ANSWER = [
  "The chain now has a story.",
  "",
  "The main story draws the whole message, and `every-step` draws one row per view.",
].join("\n");

/** The ways a turn can hold a call for the reader. */
export const APPROVAL_CASES = ["none", "plain", "command", "path"] as const;

/**
 * Which call a turn holds, and which Allow Rule its card can offer.
 *
 * `none` holds nothing; `plain` holds a call the policy suggested no rule for,
 * so its card draws two actions instead of four; `command` and `path` name the
 * Allow Rule kind the card can save.
 */
export type ApprovalCase = (typeof APPROVAL_CASES)[number];

/** What a story decides about the turn it draws. */
export type TurnSelections = {
  /** How the turn ended. */
  status?: TurnStatus;
  /** Whether the turn wrote an answer. */
  answer?: boolean;
  /** Which held call stops the turn, and which rule its card can offer. */
  approval?: ApprovalCase;
  /** Whether a subagent card sits below the header. */
  subagent?: boolean;
  /** Whether the settled turn reports its spend. */
  usage?: boolean;
  /** Whether the settled turn reports its times. */
  performance?: boolean;
};

const HELD_BASH = {
  command: "rm -rf packages/ui/dist",
  description: "Remove the stale build output",
  timeout: 10_000,
};

const HELD_EDIT = {
  path: "packages/ui/src/blocks/assistant-message.tsx",
  edits: [{ oldText: "Worked for", newText: "Worked on" }],
};

/** What a command rule offers: one exact command, saved to the Project. */
const COMMAND_OFFER: {
  descriptor: ApprovalRequestDescriptor;
  requestReason: string;
} = {
  descriptor: {
    suggestion: {
      rule: {
        kind: "command",
        tool: "bash",
        command: HELD_BASH.command,
        cwd: "/repo",
      },
      persistentScope: "project",
    },
  },
  requestReason: "This command deletes files. The policy asks before a delete.",
};

/** What a path rule offers: one directory, saved to the Project. */
const PATH_OFFER: {
  descriptor: ApprovalRequestDescriptor;
  requestReason: string;
} = {
  descriptor: {
    suggestion: {
      rule: {
        kind: "path",
        tool: "edit-file",
        dir: "packages/ui/src/blocks",
      },
      persistentScope: "project",
    },
  },
  requestReason: "The policy asks before an edit to the interface package.",
};

/** The held call each case draws. A case with no rule offers only two actions. */
const HELD_PARTS: Record<
  Exclude<ApprovalCase, "none">,
  () => AgentAssistantPart<AgentToolSet>
> = {
  command: () => heldToolPart("bash", HELD_BASH, COMMAND_OFFER),
  path: () => heldToolPart("edit-file", HELD_EDIT, PATH_OFFER),
  plain: () => heldToolPart("bash", HELD_BASH),
};

/** The steps a story's turn holds. */
const stepsOf = ({
  approval,
  subagent,
  answer,
}: Required<Pick<TurnSelections, "approval" | "subagent" | "answer">>) => {
  const parts: AgentAssistantPart<AgentToolSet>[] = [...WORK_PARTS()];

  if (approval !== "none") {
    parts.push(HELD_PARTS[approval]());
  }

  if (subagent) {
    parts.push(
      finishedToolPart(
        "create-subagent",
        {
          subagent_type: "explore",
          description: "Map the transcript render path",
          prompt: "Find the block that draws one assistant turn.",
        },
        {
          code: "ok",
          output: "Subagent started",
          metadata: {
            status: "running",
            sessionId: "child-1",
            name: "explore-1",
          },
        },
        "call-subagent-running"
      ),
      finishedToolPart(
        "create-subagent",
        {
          bot_id: "bot-reviewer",
          description: "Run the standards review",
          prompt: "Read the diff and report the breaches.",
        },
        {
          code: "ok",
          output: "Subagent finished",
          metadata: {
            status: "done",
            sessionId: "child-2",
            name: "reviewer-1",
            delegateBot: {
              id: "bot-reviewer",
              name: "Reviewer",
              avatarPath: null,
            },
          },
        },
        "call-subagent-done"
      )
    );
  }

  const steps: AgentAssistantTurn<AgentToolSet>["content"] = [
    stepOf("step-1", parts),
  ];

  if (answer) {
    steps.push(stepOf("step-2", [note(ANSWER, 4)], 4));
  }

  return steps;
};

/**
 * One turn, as the stories and their Controls ask for it.
 *
 * A turn in progress starts a moment ago, so its elapsed time reads as a run
 * that just began. A held turn has spent nothing final, so it reports no spend.
 */
export const stepChainTurn = (
  selections: TurnSelections = {}
): AgentAssistantTurn<AgentToolSet> => {
  const {
    status = "done",
    answer = true,
    approval = "none",
    subagent = false,
    usage = true,
    performance = true,
  } = selections;

  return turnOf(stepsOf({ approval, answer, subagent }), {
    id: `turn-${status}`,
    startedAt: status === "streaming" ? Date.now() - 6400 : START,
    status,
    usage: usage && status !== "streaming" && status !== "wait_review",
    performance: performance && status !== "streaming",
  });
};

/** The live statuses of the children the surfaced cards name. */
export const subagentStatuses: Record<string, SessionStatus> = {
  "child-1": "running",
  "child-2": "done",
};

/** The Bot whose face stands beside the answer. */
export const botIdentity = {
  id: "bot-default",
  name: "Aify",
  avatarPath: null,
} as const;

/** The steps of a turn, numbered as the transcript page returns them. */
const numberedSteps = (
  turn: AgentAssistantTurn<AgentToolSet>
): TurnStepsState["steps"] =>
  turn.content.flatMap((step, index) =>
    step.type === "steering" ? [] : [{ step, stepSeq: index + 1 }]
  );

/**
 * The four states of a paged chain, one per key.
 *
 * The story binds them to a control, so a reader sees the paging row change
 * without a request.
 */
export const stepPageStates = (
  turn: AgentAssistantTurn<AgentToolSet>
): Record<"loading" | "error" | "hasMore" | "loaded", TurnStepsState> => {
  const steps = numberedSteps(turn);

  return {
    loading: { steps: [], loaded: false, hasMore: false, loading: true },
    error: {
      steps: [],
      loaded: false,
      hasMore: false,
      loading: false,
      error: new Error("The page did not load."),
    },
    hasMore: {
      steps,
      loaded: true,
      hasMore: true,
      nextBeforeStepSeq: 1,
      loading: false,
    },
    loaded: { steps, loaded: true, hasMore: false, loading: false },
  };
};
