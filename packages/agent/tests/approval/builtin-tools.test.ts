import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import { createSessionAgent } from "../../src/agent-factory.js";
import { AgentSession } from "../../src/agent-session.js";
import { builtinToolRule } from "../../src/approval/classes.js";
import type { DeliverableStorePort } from "../../src/deliverables/index.js";
import type {
  AutomationToolsPort,
  BotToolsPort,
} from "../../src/extensions/capabilities.js";
import { SkillExtension } from "../../src/extensions/plugins.js";
import { JobRegistry } from "../../src/jobs/registry.js";
import { MemoryExtension } from "../../src/memory/extension.js";
import type {
  MemoryPort,
  TranscriptRecallPort,
} from "../../src/memory/types.js";
import type { AgentStore } from "../../src/storage/index.js";
import type { TimerStore } from "../../src/timers/types.js";
import { testModel, testResolveModel } from "../helpers/model-target.js";
import { testSandbox } from "../helpers/sandbox.js";
import { unusedSubagents } from "../helpers/unused-subagents.js";

const unused = (): Promise<never> =>
  Promise.reject(new Error("this guard does not call a tool"));

const refusingBots = (): BotToolsPort => ({
  list: unused,
  get: unused,
  create: unused,
  update: unused,
});

const refusingAutomations = (): AutomationToolsPort => ({
  list: unused,
  create: unused,
  update: unused,
  delete: unused,
});

const refusingDeliverables = (): DeliverableStorePort => ({
  present: unused,
  adoptFromSubagent: unused,
  getLatestByKey: unused,
  listSessionDeliverables: unused,
  listSubagentDeliverables: unused,
});

const idleTimerStore = (): TimerStore => ({
  insertTimer: unused,
  listTimers: () => Promise.resolve([]),
  cancelTimer: () => Promise.resolve(false),
  fireDueTimers: () => Promise.resolve([]),
  timerCounts: () => Promise.resolve({ pending: 0 }),
});

const idleMemory = {
  scopes: ["operator", "bot"],
  snapshot: () => Promise.resolve(null),
} as unknown as MemoryPort;

const idleRecall = {} as TranscriptRecallPort;

/**
 * Every built-in tool the default tool groups can register. `powershell` is
 * platform-conditional and its class is covered by the decision tests.
 */
const BUILTIN_TOOL_NAMES = [
  "read-file",
  "write-file",
  "edit-file",
  "delete-file",
  "grep",
  "glob",
  "bash",
  "web-fetch",
  "search-tools",
  "call-tool",
  "load-skill",
  "present-deliverable",
  "questionnaire",
  "list-bots",
  "get-bot",
  "create-bot",
  "update-bot",
  "automation-create",
  "automation-list",
  "automation-update",
  "automation-delete",
  "memory-list",
  "memory-read",
  "memory-write",
  "memory-edit",
  "memory-delete",
  "search-transcripts",
  "read-transcript",
  "list-agents",
  "create-subagent",
  "send-message",
  "stop-agent",
  "job-list",
  "job-output",
  "job-kill",
  "timer-list",
  "timer-set",
  "timer-cancel",
];

describe("the built-in approval rule table", () => {
  test("has a row for every built-in Tool that the default assembly registers", async () => {
    const projectDir = realpathSync(
      mkdtempSync(join(tmpdir(), "approval-table-guard-"))
    );
    const sessionDir = join(projectDir, "session-1");
    const agent = await createSessionAgent({
      sessionId: "session-1",
      store: {} as AgentStore,
      session: new AgentSession({ turns: [] }),
      model: { ref: testModel() },
      resolveModel: testResolveModel,
      projectDirs: [projectDir],
      sessionDir,
      sandbox: testSandbox(projectDir, sessionDir),
      subagentFactory: unusedSubagents(),
      enabledToolGroups: {
        files: true,
        shell: true,
        web: true,
        jobs: true,
        timers: true,
        subagent: true,
        bots: true,
        automations: true,
      },
      jobs: new JobRegistry(),
      timers: idleTimerStore(),
      bots: refusingBots(),
      automations: refusingAutomations(),
      deliverables: refusingDeliverables(),
      extensions: [
        new SkillExtension({ id: "skills", sources: [] }),
        new MemoryExtension({
          id: "memory",
          mode: "write",
          memory: idleMemory,
          recall: idleRecall,
        }),
      ],
    });

    try {
      const names = Object.keys(agent.tools);
      expect(names).toStrictEqual(expect.arrayContaining(BUILTIN_TOOL_NAMES));
      expect(
        names.filter((name) => builtinToolRule(name) === undefined)
      ).toStrictEqual([]);
    } finally {
      await agent.dispose();
    }
  });
});
