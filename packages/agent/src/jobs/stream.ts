import type {
  BackgroundJobItem,
  JobOutputStreamEvent,
} from "@workspace/agent-client";

import { JobError } from "./error";
import { isTerminalJobStatus, toBackgroundJobItem } from "./registry";
import type { JobRegistry } from "./registry";
import type { JobView } from "./types";

/**
 * Stream chronological observer output for one job owned by `ownerSessionId`.
 *
 * Strictly enforces `job.owner === ownerSessionId` (excluding unowned jobs) and
 * never moves `modelCursor` or consumes `resultDelivered`.
 */
export function streamJobOutput(
  jobs: JobRegistry,
  ownerSessionId: string,
  jobId: string,
  fromByte = 0
): ReadableStream<JobOutputStreamEvent> {
  const initialView = jobs.get(jobId, ownerSessionId);
  if (initialView.owner !== ownerSessionId) {
    throw new JobError(`No job with id "${jobId}".`, "JOB_FOREIGN_SESSION");
  }

  // Validate `fromByte` upfront using `readAt`'s single authoritative check.
  const initialRead = jobs.readAt(jobId, fromByte, ownerSessionId);
  let offset = Math.max(fromByte, initialRead.next);
  let closed = false;
  let unsubscribe: (() => void) | undefined;

  const closeStream = (
    controller: ReadableStreamDefaultController<JobOutputStreamEvent>
  ): void => {
    if (closed) {
      return;
    }
    closed = true;
    unsubscribe?.();
    unsubscribe = undefined;
    try {
      controller.close();
    } catch {
      // Stream is already closed or canceled by the reader.
    }
  };

  const enqueue = (
    controller: ReadableStreamDefaultController<JobOutputStreamEvent>,
    event: JobOutputStreamEvent
  ): boolean => {
    if (closed) {
      return false;
    }
    try {
      controller.enqueue(event);
      return true;
    } catch {
      closed = true;
      unsubscribe?.();
      unsubscribe = undefined;
      return false;
    }
  };

  const emitRead = (
    controller: ReadableStreamDefaultController<JobOutputStreamEvent>,
    read: ReturnType<JobRegistry["readAt"]>,
    view: JobView
  ): void => {
    offset = Math.max(offset, read.next);
    if (read.chunks.length === 0 && !read.lossy) {
      return;
    }
    enqueue(controller, {
      type: "chunks",
      chunks: [...read.chunks],
      nextOffset: offset,
      lossy: read.lossy,
      spillPaths: [...(view.output.spillPaths ?? [])],
    });
  };

  const flushChunks = (
    controller: ReadableStreamDefaultController<JobOutputStreamEvent>
  ): void => {
    const read = jobs.readAt(jobId, offset, ownerSessionId);
    const view = jobs.get(jobId, ownerSessionId);
    emitRead(controller, read, view);
  };

  const finishStream = (
    controller: ReadableStreamDefaultController<JobOutputStreamEvent>,
    settledView: JobView
  ): void => {
    flushChunks(controller);
    const result = jobs.peekResult(jobId, ownerSessionId);
    const item: BackgroundJobItem = toBackgroundJobItem(settledView);
    enqueue(controller, {
      type: "done",
      job: item,
      ...(result === undefined ? {} : { result }),
      spillPaths: [...(settledView.output.spillPaths ?? [])],
    });
    closeStream(controller);
  };

  return new ReadableStream<JobOutputStreamEvent>({
    start: (controller) => {
      unsubscribe = jobs.events.subscribe(
        { owner: ownerSessionId },
        (event) => {
          if (closed) {
            return;
          }
          if (event.type === "output") {
            if (event.id === jobId) {
              flushChunks(controller);
            }
            return;
          }
          if (event.job.id !== jobId) {
            return;
          }
          if (event.type === "progress" || event.type === "stopping") {
            enqueue(controller, {
              type: "status",
              job: toBackgroundJobItem(event.job),
            });
            return;
          }
          if (event.type === "settled") {
            finishStream(controller, event.job);
            return;
          }
          if (event.type === "removed") {
            closeStream(controller);
          }
        }
      );

      emitRead(controller, initialRead, initialView);
      if (isTerminalJobStatus(initialView.status)) {
        finishStream(controller, initialView);
      }
    },
    cancel: () => {
      closed = true;
      unsubscribe?.();
      unsubscribe = undefined;
    },
  });
}
