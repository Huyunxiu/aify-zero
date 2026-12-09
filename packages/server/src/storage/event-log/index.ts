import type { Database } from "@workspace/db";

import type { SessionLocks } from "../session-lock";
import { JsonlEventLog } from "./jsonl";
import { SqliteEventLog } from "./sqlite";
import { DEFAULT_COMPRESS_IDLE_DAYS } from "./types";
import type { SessionEventLog, SessionEventLogBackend } from "./types";

/** The environment variable that selects the Session Event Log backend. */
export const EVENT_STORE_ENV = "AIFY_EVENT_STORE";
/** The environment variable that sets the idle days before a log becomes cold. */
export const EVENT_COMPRESS_IDLE_DAYS_ENV = "AIFY_EVENT_COMPRESS_IDLE_DAYS";

/** The backend and the cold window that one runtime uses. */
export type EventLogSettings = {
  readonly backend: SessionEventLogBackend;
  /** A non-negative whole number of days; 0 disables cold compression. */
  readonly compressIdleDays: number;
};

/** The backend a value names, or a throw that stops the server. */
function backendOf(
  value: string | undefined,
  fallback: SessionEventLogBackend
): SessionEventLogBackend {
  if (value === undefined || value === "") {
    return fallback;
  }
  if (value === "jsonl" || value === "sqlite") {
    return value;
  }

  throw new Error(
    `${EVENT_STORE_ENV} must be "jsonl" or "sqlite"; got "${value}".`
  );
}

/** The idle window a value names, or a throw that stops the server. */
function idleDaysOf(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(
      `${EVENT_COMPRESS_IDLE_DAYS_ENV} must be a whole number of days, 0 or more; got "${value}".`
    );
  }

  return parsed;
}

/**
 * Read the Session Event Log settings, and fail fast on a value this build does
 * not know.
 *
 * A typo in the backend name would otherwise write the record to the wrong
 * place and look like data loss. The programmatic options win over the
 * environment, so an isolated test does not change `process.env`.
 * @param input - the environment, and the options that override it.
 * @returns the backend and the cold window.
 */
export function readEventLogSettings(
  input: {
    env?: NodeJS.ProcessEnv;
    backend?: SessionEventLogBackend;
    compressIdleDays?: number;
  } = {}
): EventLogSettings {
  const env = input.env ?? process.env;

  return {
    // The option is the authority: a caller that names a backend does not want
    // the environment to answer a different one.
    backend: input.backend ?? backendOf(env[EVENT_STORE_ENV], "jsonl"),
    compressIdleDays:
      input.compressIdleDays ??
      idleDaysOf(env[EVENT_COMPRESS_IDLE_DAYS_ENV], DEFAULT_COMPRESS_IDLE_DAYS),
  };
}

/**
 * Create the Session Event Log backend that the settings name.
 *
 * The two backends pass one contract, so nothing above this factory knows
 * which one runs.
 */
export function createSessionEventLog(input: {
  db: Database;
  settings: EventLogSettings;
  sessionDirOf: (sessionId: string) => string;
  locks: SessionLocks;
}): SessionEventLog {
  if (input.settings.backend === "sqlite") {
    return new SqliteEventLog(input.db, input.locks);
  }

  return new JsonlEventLog({
    sessionDirOf: input.sessionDirOf,
    locks: input.locks,
  });
}
