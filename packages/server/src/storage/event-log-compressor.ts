import { logger } from "@workspace/shared/logger";

/** The interval between two idle-compression scans of every session. */
export const COMPRESS_SCAN_INTERVAL_MS = 60 * 60 * 1000;

/** What one compression pass costs the rest of the process: nothing it can see. */
export type IdleCompressionPort = {
  compressIdleEventLogs(options?: { now?: number }): Promise<number>;
};

export type EventLogCompressor = {
  /** Start the hourly scan. A scan already starts before the first interval. */
  start(): void;
  /** Stop the scan and wait for the pass that runs now. */
  stop(): Promise<void>;
  /** Run one pass now; a test uses it instead of the timer. */
  scan(now?: number): Promise<number>;
};

/**
 * Compress the Session Event Logs of idle sessions in the background.
 *
 * Cold compression reclaims disk space, and no reader waits for it: the pass
 * runs beside the server, never inline with a request. One pass at a time, so
 * a slow disk does not stack scans.
 */
export function createEventLogCompressor(input: {
  readonly store: IdleCompressionPort;
  readonly intervalMs?: number;
}): EventLogCompressor {
  const intervalMs = input.intervalMs ?? COMPRESS_SCAN_INTERVAL_MS;
  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<number> | undefined;

  const scan = async (now?: number): Promise<number> => {
    try {
      const sealed = await input.store.compressIdleEventLogs(
        now === undefined ? {} : { now }
      );
      if (sealed > 0) {
        logger.info(
          `[event-log] compressed ${sealed} idle session log(s) to zstd`
        );
      }
      return sealed;
    } catch (error) {
      logger.warn("[event-log] the idle compression pass failed", error);
      return 0;
    }
  };

  const runOnce = (): Promise<number> => {
    running ??= scan().finally(() => {
      running = undefined;
    });
    return running;
  };

  return {
    start() {
      if (timer !== undefined) {
        return;
      }
      void runOnce();
      timer = setInterval(() => {
        void runOnce();
      }, intervalMs);
      // The scan must not keep the process alive when the server stops.
      timer.unref();
    },
    async stop() {
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      await running;
    },
    scan,
  };
}
