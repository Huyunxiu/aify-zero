import { createAgentRunner, createTimerScheduler } from "@workspace/agent";

import { createJobNoticeAdapter } from "./job-notices";
import { JOB_REGISTRY } from "./jobs";
import { createOutboxDispatcher } from "./outbox/dispatcher";
import {
  clearSessionSandboxes,
  releaseSessionSandbox,
} from "./sandbox/registry";
import { resolveSessionHost } from "./session/agent";
import { createSessionHost } from "./session/host";
import { SQLiteStore } from "./storage/sqlite-store";

/** Process-wide runner instance used by all routes, startup, and shutdown. */
const store = new SQLiteStore();

/** Process-wide outbox dispatcher started and stopped by `serve.ts`. */
export const outboxDispatcher = createOutboxDispatcher({ store });

/**
 * The knobs the agent runtime reads from the environment.
 *
 * None of them has a settings surface: a decision to put one in the database
 * waits for the second use case, as `AIFY_SANDBOX_ADAPTER` does. ADR 0042 says
 * what the two subagent knobs mean and what their defaults are; the timer scan
 * moves only so an end-to-end case can see a due timer within a minute instead
 * of two scans.
 */
const SCAN_MS_ENV = "AIFY_TIMER_SCAN_MS";
const SUBAGENT_LIMIT_ENV = "AIFY_SUBAGENT_LIMIT";
const SUBAGENT_TIMEOUT_ENV = "AIFY_SUBAGENT_TIMEOUT_MS";

/** A positive whole number from the environment; unset or malformed means "use the default". */
const positiveEnv = (name: string): number | undefined => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") {
    return undefined;
  }

  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
};

/** Read once: these do not change while the process runs. */
const subagentLimit = positiveEnv(SUBAGENT_LIMIT_ENV);
const subagentTimeoutMs = positiveEnv(SUBAGENT_TIMEOUT_ENV);

export const agentRunner = createAgentRunner({
  store,
  jobs: JOB_REGISTRY,
  timers: store,
  // The store implements the outbox recorder port directly so the runner depends only on the port.
  outbox: store,
  ...(subagentLimit === undefined ? {} : { subagentLimit }),
  ...(subagentTimeoutMs === undefined ? {} : { subagentTimeoutMs }),
  resolveHost: resolveSessionHost,
});

// Deliver job completion notices to the owner inbox and wake idle sessions.
JOB_REGISTRY.setNoticeAdapter(
  createJobNoticeAdapter({
    registry: JOB_REGISTRY,
    notices: agentRunner.notices,
    store,
  })
);

/**
 * Process-wide timer scan loop started and stopped by `serve.ts`.
 *
 * Converts due timers into inbox items while letting the runner own every start
 * via its public `wake` entry point (ADR 0012).
 */
const scanMs = positiveEnv(SCAN_MS_ENV);

export const timerScheduler = createTimerScheduler({
  store,
  wake: (sessionId) => {
    agentRunner.wake(sessionId);
  },
  ...(scanMs === undefined ? {} : { intervalMs: scanMs }),
});

/** Process-wide Session Host sitting between transport routers and the runner + sandbox registry. */
export const sessionHost = createSessionHost({
  runner: agentRunner,
  store,
  sandboxes: {
    release: releaseSessionSandbox,
    clear: clearSessionSandboxes,
  },
});
