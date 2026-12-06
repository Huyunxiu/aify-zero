/**
 * Watch one `Job`'s raw output.
 *
 * The stream is a chronological read from the job's ring buffer: chunks carry
 * their byte offset and may report a gap, and the stream ends with the settled
 * job. Opening it never moves what the model has read, so a reader can watch a
 * running job without taking its output away from the run.
 */
import type {
  BackgroundJobItem,
  JobChunk,
  JobOutputStreamEvent,
} from "@workspace/agent-client";
import * as React from "react";

/** The port a caller supplies to open the stream. */
export type OpenJobOutput = (input: {
  jobId: string;
  fromByte?: number;
  abortSignal: AbortSignal;
}) => Promise<ReadableStream<JobOutputStreamEvent> | undefined>;

export type JobOutputState = {
  readonly chunks: readonly JobChunk[];
  readonly done: boolean;
  readonly error: Error | undefined;
  /** Whether the ring buffer dropped bytes before the first chunk. */
  readonly lossy: boolean;
  readonly result: string | undefined;
  readonly spillPaths: readonly string[];
  /** Read the stream again from the first byte. */
  readonly retry: () => void;
};

type State = {
  readonly chunks: readonly JobChunk[];
  readonly done: boolean;
  readonly error: Error | undefined;
  readonly lossy: boolean;
  readonly result: string | undefined;
  readonly spillPaths: readonly string[];
};

type Action =
  | { readonly type: "reset" }
  | { readonly type: "event"; readonly event: JobOutputStreamEvent }
  | { readonly type: "failed"; readonly error: Error };

const INITIAL: State = {
  chunks: [],
  done: false,
  error: undefined,
  lossy: false,
  result: undefined,
  spillPaths: [],
};

function reduce(state: State, action: Action): State {
  switch (action.type) {
    case "reset": {
      return INITIAL;
    }
    case "failed": {
      return { ...state, error: action.error };
    }
    case "event": {
      const { event } = action;

      switch (event.type) {
        case "chunks": {
          return {
            ...state,
            chunks: [...state.chunks, ...event.chunks],
            lossy: state.lossy || event.lossy,
            spillPaths: event.spillPaths,
          };
        }
        case "status": {
          return state;
        }
        case "done": {
          return {
            ...state,
            done: true,
            result: event.result,
            spillPaths: event.spillPaths,
          };
        }
        default: {
          return state;
        }
      }
    }
    default: {
      return state;
    }
  }
}

/**
 * @param open - Opens the output stream for a job.
 * @param job - The job to watch; its id selects the stream.
 * @param enabled - A closed pane passes `false` and reads nothing.
 */
export function useJobOutput(
  open: OpenJobOutput,
  job: BackgroundJobItem,
  enabled = true
): JobOutputState {
  const [state, dispatch] = React.useReducer(reduce, INITIAL);
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    if (!enabled) {
      return;
    }

    const controller = new AbortController();
    let active = true;

    dispatch({ type: "reset" });

    const read = async (): Promise<void> => {
      try {
        const stream = await open({
          jobId: job.id,
          abortSignal: controller.signal,
        });

        if (stream === undefined || !active) {
          return;
        }

        const reader = stream.getReader();

        try {
          for (;;) {
            const { value, done } = await reader.read();

            if (done || !active) {
              return;
            }

            if (value !== undefined) {
              dispatch({ event: value, type: "event" });
            }
          }
        } finally {
          reader.releaseLock();
        }
      } catch (error) {
        if (!active || controller.signal.aborted) {
          return;
        }

        dispatch({
          error: error instanceof Error ? error : new Error(String(error)),
          type: "failed",
        });
      }
    };

    void read();

    return () => {
      active = false;
      controller.abort();
    };
  }, [attempt, enabled, job.id, open]);

  return {
    chunks: state.chunks,
    done: state.done,
    error: state.error,
    lossy: state.lossy,
    result: state.result,
    retry: () => setAttempt((current) => current + 1),
    spillPaths: state.spillPaths,
  };
}
