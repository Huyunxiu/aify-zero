import type {
  AgentUserTurn,
  JobOutputStreamEvent,
  InboxItem,
  SessionBackgroundActivities,
} from "@workspace/agent-client";
import { ModelEffort } from "@workspace/shared/constants";

import type { BackgroundActivityValue } from "../../src/blocks/background-activity/context";
import type { AgentCommand, AgentSkill } from "../../src/blocks/composer";
import type { QuestionnairePart } from "../../src/blocks/questionnaire";
import {
  backgroundActivityCounts,
  groupBackgroundActivitiesByKind,
} from "../../src/lib/background-activity";
import type { ModelOption } from "../../src/lib/models";

export const noop = (): void => {
  // A fixture reports no action.
};

export const modelOption = (
  overrides: Partial<ModelOption> = {}
): ModelOption => ({
  acceptsImage: true,
  context: 100_000,
  name: "DeepSeek V4",
  providerId: "deepseek",
  providerName: "DeepSeek",
  providerBaseURL: "",
  providerProtocol: "openai-chat",
  reasoning: true,
  ref: { modelId: "deepseek-v4", providerId: "deepseek" },
  ...overrides,
});

export const project = () => ({
  additionalDirs: [],
  id: "project-1",
  name: "aify-zero",
  primaryDir: "/home/ubuntu/aify-zero",
});

export const commands: AgentCommand[] = [
  {
    description: "Compact the context of this chat",
    id: "compact",
    name: "compact",
    type: "command",
  },
];

export const skills: AgentSkill[] = [];

/** A job output stream with no chunk: a surface that opens no stream uses it. */
export const emptyJobOutput = (): ReadableStream<JobOutputStreamEvent> =>
  new ReadableStream<JobOutputStreamEvent>({
    start(controller) {
      controller.close();
    },
  });

/** A value with nothing running. */
export const emptyActivity = (): BackgroundActivityValue => ({
  activities: undefined,
  controls: {
    cancelTimer: noop,
    killJob: noop,
    pending: new Set(),
    respondSubagentApproval: () => Promise.resolve(false),
    stopSubagent: noop,
  },
  counts: { active: 0, jobs: 0, subagents: 0, timers: 0 },
  groups: { jobs: [], subagents: [], timers: [] },
  loaded: false,
  openJobOutput: () => Promise.resolve(emptyJobOutput()),
  openPanel: noop,
  refresh: noop,
  selectSubagent: noop,
});

/** One unit of each kind, as one session snapshot. */
const runningActivities = (): SessionBackgroundActivities => {
  const now = Date.now();

  return {
    jobs: [
      {
        id: "job-1",
        kind: "shell",
        label: "pnpm test",
        outputBytes: 2048,
        spillPaths: [],
        startedAt: now - 95_000,
        status: "running",
      },
    ],
    subagents: [
      {
        createdAt: now - 180_000,
        description: "Find which stories a block needs",
        name: "Stories scout",
        runningSince: now - 120_000,
        sessionId: "subagent-1",
        status: "running",
        subagentType: "explore",
        updatedAt: now - 5000,
      },
    ],
    timers: [
      {
        createdAt: now - 600_000,
        dueAt: now + 300_000,
        id: "timer-1",
        note: "Report the composer states",
      },
    ],
  };
};

/** A background activity value with one unit of each kind. */
export const runningActivity = (): BackgroundActivityValue => {
  const snapshot = runningActivities();

  return {
    ...emptyActivity(),
    activities: snapshot,
    counts: backgroundActivityCounts(snapshot),
    groups: groupBackgroundActivitiesByKind(snapshot),
    loaded: true,
  };
};

const userTurn = (text: string, id: string): AgentUserTurn => {
  const now = Date.now();

  return {
    content: [
      {
        content: [{ createdAt: now, text, type: "text" }],
        createdAt: now,
        id: `step-${id}`,
        status: "done",
        type: "user",
      },
    ],
    createdAt: now,
    id: `turn-${id}`,
    status: "done",
    type: "user",
  };
};

const inboxItem = (
  id: string,
  seq: number,
  text: string,
  deliverAt: InboxItem["deliverAt"]
): InboxItem => ({
  content: userTurn(text, id),
  createdAt: Date.now(),
  dedupeKey: id,
  deliverAt,
  id,
  kind: "user-message",
  payload: { model: { modelId: "deepseek-v4", providerId: "deepseek" } },
  seq,
  sessionId: "session-1",
});

/** Two items the server holds for the next run. */
export const queuedMessages = (): InboxItem[] => [
  inboxItem(
    "inbox-1",
    1,
    "Run the tests on the composer block.",
    "run-boundary"
  ),
  inboxItem("inbox-2", 2, "Then check the narrow layout.", "step-boundary"),
];

/** The questionnaire that takes the Composer's place. */
export const questionnairePart = (): QuestionnairePart =>
  ({
    approval: { createdAt: Date.now(), id: "approval-1", isAutomatic: false },
    input: {
      description: "The run needs one decision before it continues.",
      questions: [
        {
          allowOther: true,
          choices: [
            { label: "Keep it local", value: "local" },
            { label: "Open a pull request", value: "pull-request" },
          ],
          id: "release",
          prompt: "How should the change land?",
        },
      ],
      title: "One question",
    },
    rawInput: "",
    state: "approval-requested",
    toolCallId: "call-1",
    type: "tool-questionnaire",
  }) as QuestionnairePart;

export const defaultEffort = ModelEffort.Default;
