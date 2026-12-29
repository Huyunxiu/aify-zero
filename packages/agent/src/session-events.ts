import type {
  AgentStreamEvent,
  AgentUserTurn,
  BackgroundActivityEvent,
  JSONValue,
  SessionCursor,
  SessionStreamEvent,
} from "@workspace/agent-client";
import { generateSessionId } from "@workspace/agent-client";
import { logger } from "@workspace/shared/logger";
import type { ToolSet } from "ai";

import type { Agent } from "./agents";
import type { ExtensionSignalOptions } from "./extensions/capabilities";

type RetainedExtensionSignal = {
  seq: number;
  pluginId: string;
  kind: string;
  payload: JSONValue;
};

/**
 * One run as the session channel records it.
 *
 * Only the run that is still live is kept: a settled run is already in the
 * transcript, and a reader wants the current run from its start, not another one.
 */
type RunRecord<TOOLS extends ToolSet> = {
  streamId: string;
  /**
   * The run's identity inside this channel.
   *
   * A token, not the run id: the registry compares this object even when two
   * runs of one session were given the same id by an older writer.
   */
  token: object;
  /** The ids of the user turns the run claimed, in transcript order; absent when no inbox item started it. */
  turnIds?: readonly string[];
  /** The content of those turns, one per id; a reader may have sent none of them and seen none. */
  turns?: readonly AgentUserTurn[];
  /** The sequence number of this run's `run.start`; a reconnect replays it before the events. */
  startSeq: number;
  /** Index in `events` where a cursorless late subscriber starts replay. */
  replayStartIndex: number;
  events: { seq: number; event: AgentStreamEvent<TOOLS> }[];
  /** Latest retained live-run signals keyed by `pluginId\0kind`; cleared on `endRun`. */
  retainedSignals: Map<string, RetainedExtensionSignal>;
  done: boolean;
  failure?: string;
};

/**
 * The user turns one run claimed.
 *
 * `turnIds` is their identity, in transcript order; `turns` is their content,
 * one per id. A turn the runner started itself (for example the completion
 * notice of a background job) is not in the reader's hands, so its content
 * travels with `run.start`.
 */
export type StartedTurns = {
  turnIds?: readonly string[];
  turns?: readonly AgentUserTurn[];
};

type Subscriber<TOOLS extends ToolSet> = {
  send: (event: SessionStreamEvent<TOOLS>) => void;
};

/**
 * The event stream of one session.
 *
 * A run is one segment, and the page asks what happens next in the session.
 * This layer joins the two: a run start, its events, and its end are numbered
 * and broadcast here, so a reader resumes from its own cursor across the gap
 * between runs without dropping the connection.
 *
 * The registry manages the channel's finite life: once a run is done and
 * nobody listens, it is dropped, so a long-running server does not keep a
 * record for every session it has seen.
 */
class SessionEventChannel<TOOLS extends ToolSet> {
  readonly epoch = crypto.randomUUID();

  #seq = 0;

  #run: RunRecord<TOOLS> | undefined;

  readonly #subscribers = new Set<Subscriber<TOOLS>>();

  /**
   * Whether this channel cannot end a run any more: nobody listens, and no run
   * is live. Every other combination may still have a run to report.
   */
  get isFinished(): boolean {
    const idle = this.#run === undefined || this.#run.done;

    return idle && this.#subscribers.size === 0;
  }

  hasSubscribers(): boolean {
    return this.#subscribers.size > 0;
  }

  startRun(streamId: string, token: object, started: StartedTurns = {}): void {
    if (this.#run && !this.#run.done) {
      // One session should run one run at a time. When it happens anyway, the
      // earlier reader can never see the end of that run; mark it ended instead
      // of leaving it hanging in the channel.
      logger.warn("[session-events] a run started while another was running", {
        previous: this.#run.streamId,
        next: streamId,
      });
      this.endRun(this.#run.token, "superseded");
    }

    const seq = this.#next();
    this.#run = {
      done: false,
      events: [],
      retainedSignals: new Map(),
      replayStartIndex: 0,
      startSeq: seq,
      streamId,
      token,
      ...(started.turnIds === undefined ? {} : { turnIds: started.turnIds }),
      ...(started.turns === undefined ? {} : { turns: started.turns }),
    };
    this.#broadcast(this.#runStart({ ...this.#run }));
  }

  publish(token: object, event: AgentStreamEvent<TOOLS>): void {
    const run = this.#run;
    if (!run || run.done || run.token !== token) {
      // Not the current run: a reader wants this one, and the old one is
      // already in the transcript.
      return;
    }

    if (event.type === "turn.start") {
      // Fresh cursorless subscribers already read settled turns from DB, while
      // reconnecting cursor subscribers still need earlier split events.
      run.replayStartIndex = run.events.length;
    }

    const seq = this.#next();
    run.events.push({ event, seq });
    if (event.type === "turn.finish" || event.type === "turn.steer") {
      run.replayStartIndex = run.events.length;
    }
    this.#broadcast({ event, seq, streamId: run.streamId, type: "run.event" });
  }

  endRun(token: object, failure?: string): void {
    const run = this.#run;
    if (!run || run.token !== token) {
      return;
    }

    run.done = true;
    run.failure = failure;

    const seq = this.#next();
    this.#broadcast({
      ...(failure === undefined ? {} : { failure }),
      seq,
      streamId: run.streamId,
      type: "run.end",
    });

    // A settled run is never replayed, so its events are no longer needed. The
    // record stays until the next run or the channel's removal so the end is
    // still reportable.
    run.events.length = 0;
    run.retainedSignals.clear();
  }

  /**
   * Push one transient background activity snapshot to online subscribers.
   *
   * Never writes to `run.events` so reconnect replay stays limited to the live
   * run; clients reconcile activity state via the aggregate read endpoint.
   */
  broadcastActivity(activity: BackgroundActivityEvent): void {
    if (this.#subscribers.size === 0) {
      return;
    }

    const seq = this.#next();
    this.#broadcast({ type: "activity", seq, activity });
  }

  /**
   * Push one transient extension signal to online subscribers without persisting it.
   *
   * When `retainForRun` is set during a live Run, stores the newest payload for
   * `(pluginId, kind)` in memory until `endRun` so reconnecting or returning
   * subscribers catch up immediately.
   */
  broadcastExtensionSignal(
    pluginId: string,
    kind: string,
    payload: JSONValue,
    options?: ExtensionSignalOptions
  ): void {
    const live = this.#run?.done === false ? this.#run : undefined;
    const key = `${pluginId}\u0000${kind}`;
    const retain = options?.retainForRun === true && live !== undefined;
    if (!retain && live !== undefined) {
      live.retainedSignals.delete(key);
    }
    if (!retain && this.#subscribers.size === 0) {
      return;
    }

    const seq = this.#next();
    if (retain) {
      live.retainedSignals.set(key, {
        seq,
        pluginId,
        kind,
        payload,
      });
    }
    if (this.#subscribers.size > 0) {
      this.#broadcast({ type: "extension", seq, pluginId, kind, payload });
    }
  }

  /**
   * Read what follows the cursor on this session.
   *
   * Without a cursor, or with one from another channel instance, this replays
   * only a run that is still live: a settled run is already in the transcript,
   * and replaying it would say the same thing twice. The stream stays open
   * after the replay; the next run's `run.start` arrives on the same
   * connection.
   */
  subscribe(since?: SessionCursor): ReadableStream<SessionStreamEvent<TOOLS>> {
    let subscriber: Subscriber<TOOLS> | undefined;

    return new ReadableStream<SessionStreamEvent<TOOLS>>({
      cancel: () => {
        if (subscriber) {
          this.#subscribers.delete(subscriber);
        }
      },
      start: (controller) => {
        const live = this.#run?.done === false ? this.#run : undefined;

        // Where the replay starts. `ready` reports this lower bound, and every
        // event sent after it has a higher sequence number, so a reader that
        // keeps it as its cursor neither repeats nor skips one.
        const hasCursor = since?.epoch === this.epoch;
        const after = hasCursor
          ? since.seq
          : live === undefined
            ? this.#seq
            : live.startSeq - 1;

        controller.enqueue({ epoch: this.epoch, seq: after, type: "ready" });

        if (live) {
          controller.enqueue(this.#runStart(live));

          const startIndex = hasCursor ? 0 : live.replayStartIndex;
          for (let index = startIndex; index < live.events.length; index += 1) {
            const buffered = live.events[index]!;
            if (buffered.seq > after) {
              controller.enqueue({
                event: buffered.event,
                seq: buffered.seq,
                streamId: live.streamId,
                type: "run.event",
              });
            }
          }

          if (live.retainedSignals.size > 0) {
            const retained = [...live.retainedSignals.values()].toSorted(
              (a, b) => a.seq - b.seq
            );
            for (const signal of retained) {
              if (signal.seq > after) {
                controller.enqueue({
                  type: "extension",
                  seq: signal.seq,
                  pluginId: signal.pluginId,
                  kind: signal.kind,
                  payload: signal.payload,
                });
              }
            }
          }
        }

        const self: Subscriber<TOOLS> = {
          send: (event) => {
            try {
              controller.enqueue(event);
            } catch {
              // The reader is gone; stop writing to it.
              this.#subscribers.delete(self);
            }
          },
        };

        subscriber = self;
        this.#subscribers.add(self);
      },
    });
  }

  /**
   * The start envelope of one run.
   *
   * The same run is announced twice: once when it starts and once on replay.
   * Both fields must match, so the envelope is built only here.
   */
  #runStart(run: RunRecord<TOOLS>): SessionStreamEvent<TOOLS> {
    return {
      seq: run.startSeq,
      streamId: run.streamId,
      type: "run.start",
      ...(run.turnIds === undefined ? {} : { turnIds: run.turnIds }),
      ...(run.turns === undefined ? {} : { turns: run.turns }),
    };
  }

  #next(): number {
    this.#seq += 1;
    return this.#seq;
  }

  #broadcast(event: SessionStreamEvent<TOOLS>): void {
    for (const subscriber of this.#subscribers) {
      subscriber.send(event);
    }
  }
}

/**
 * What one run asks of its registry: publish one event, close its segment, and
 * release its agent. The registry builds these closures, so the run exposes no
 * step a caller could run out of order.
 */
type RunHandlers<TOOLS extends ToolSet> = {
  publish: (event: AgentStreamEvent<TOOLS>) => void;
  end: (failure: string | undefined) => void;
  finish: (run: Run<TOOLS>) => Promise<void>;
};

/**
 * What a caller may know about one live run.
 *
 * The registry creates the handle, and the runner or the subagent supervisor
 * holds it for two facts: the agent to stop, and the promise that settles when
 * the run ends. The handle is an interface, not the implementation; the class
 * behind it stays inside this module.
 */
export type RunHandle = {
  readonly streamId: string;
  readonly sessionId: string;
  readonly agent: Agent;
  /** Whether the run has not ended yet. */
  isLive(): boolean;
  /** Resolves once the run has ended. */
  whenFinished(): Promise<void>;
};

/**
 * One live run inside its session's event stream.
 *
 * The run drains the stream the agent produced and publishes every event into
 * the session channel, which owns the one buffer a reader replays from.
 *
 * The registry creates a run only through {@link SessionEventRegistry.registerRun}
 * and ends it through {@link SessionEventRegistry.finishRun}, so the order of
 * start, events, and end has one writer.
 */
class Run<TOOLS extends ToolSet> implements RunHandle {
  readonly streamId: string;
  readonly sessionId: string;
  readonly agent: Agent;

  readonly #source: ReadableStream<AgentStreamEvent<TOOLS>>;
  readonly #handlers: RunHandlers<TOOLS>;
  readonly #finished: Promise<void>;
  #resolveFinished!: () => void;
  #done = false;
  #released = false;
  #failure: unknown;

  constructor(
    streamId: string,
    agent: Agent,
    stream: ReadableStream<AgentStreamEvent<TOOLS>>,
    handlers: RunHandlers<TOOLS>
  ) {
    this.streamId = streamId;
    this.sessionId = agent.sessionId;
    this.agent = agent;
    this.#source = stream;
    this.#handlers = handlers;
    this.#finished = new Promise<void>((resolve) => {
      this.#resolveFinished = resolve;
    });
  }

  isLive(): boolean {
    return !this.#done;
  }

  whenFinished(): Promise<void> {
    return this.#finished;
  }

  /** Starts draining the source into the session channel. The registry calls this once. */
  start(): void {
    void this.#drain();
  }

  /** Releases the agent once. The registry calls this when the run settles. */
  async release(): Promise<void> {
    if (this.#released) {
      return;
    }

    this.#released = true;

    try {
      await this.agent.dispose();
    } catch (error) {
      logger.warn("[session-events] failed to dispose the agent", error);
    }
  }

  async #drain(): Promise<void> {
    const reader = this.#source.getReader();

    try {
      while (true) {
        const { value, done } = await reader.read();

        if (done) {
          break;
        }

        this.#handlers.publish(value);
      }
    } catch (error) {
      this.#failure = error;
    } finally {
      reader.releaseLock();
      this.#settle();
      // The runner's `onFinish` usually disposes the agent before the source
      // closes. This call is the fallback for the case where it had no handle
      // yet; both paths run the same idempotent finish.
      await this.#handlers.finish(this);
    }
  }

  #settle(): void {
    if (this.#done) {
      return;
    }

    this.#done = true;
    this.#handlers.end(this.#failureReason());
    this.#resolveFinished();
  }

  /** The failure that ended the run, in the form the channel reports. */
  #failureReason(): string | undefined {
    const failure = this.#failure;

    if (failure === undefined) {
      return undefined;
    }
    if (failure instanceof Error) {
      return failure.message;
    }

    return typeof failure === "string" ? failure : "unknown failure";
  }
}

/**
 * Every session's event stream in one runner.
 *
 * Runs start and end here, and the events themselves flow through the same
 * seam, so there is no second observation point. The registry is an instance,
 * not a process singleton: a host routes each session to one runner instance so
 * the run lock and the event sequence never split.
 *
 * The run index is keyed by session id, because that is what a client holds;
 * the stream id names one particular run, and the server is the only side that
 * needs that distinction.
 */
export class SessionEventRegistry<TOOLS extends ToolSet = ToolSet> {
  readonly #channels = new Map<string, SessionEventChannel<TOOLS>>();
  readonly #runs = new Map<string, Run<TOOLS>>();
  readonly #finishers = new WeakMap<RunHandle, () => Promise<void>>();

  /**
   * Register one run and start draining its stream.
   *
   * The handle comes back so the caller that started the turn can wait on its
   * ending, or pass it to {@link finishRun}, rather than looking it up again by
   * the session it came from.
   *
   * A run that replaces a live one is also aborted: its readers were just told
   * the run ended as `superseded`, and a source that never closes must not keep
   * its agent alive.
   */
  registerRun(
    streamId: string,
    agent: Agent,
    stream: ReadableStream<AgentStreamEvent<TOOLS>>,
    started: StartedTurns = {}
  ): RunHandle {
    const previous = this.#runs.get(agent.sessionId);
    const token = {};
    const run = new Run(streamId, agent, stream, {
      end: (failure) => this.#endChannel(agent.sessionId, token, failure),
      finish: (finished) => this.finishRun(finished),
      publish: (event) => this.#publish(agent.sessionId, token, event),
    });
    this.#runs.set(agent.sessionId, run);
    this.#finishers.set(run, () => this.#finish(run));

    // The channel knows the run starts before any event can arrive: a reader
    // always gets `run.start` before the events that belong to it.
    this.#channelFor(agent.sessionId).startRun(streamId, token, started);

    if (previous !== undefined && previous !== run && previous.isLive()) {
      previous.agent.abort();
    }

    run.start();
    return run;
  }

  /** The run a session holds now, or undefined when it holds none. */
  run(sessionId: string): RunHandle | undefined {
    return this.#runs.get(sessionId);
  }

  /** The run a session is making now, or undefined when it is idle. */
  liveRun(sessionId: string): RunHandle | undefined {
    const run = this.#runs.get(sessionId);
    return run !== undefined && run.isLive() ? run : undefined;
  }

  /**
   * Every run that has not ended yet.
   *
   * A main turn, a resumed approval run, a manual compaction, and a subagent
   * run all register here, so a shutdown has one list to drain.
   */
  liveRuns(): RunHandle[] {
    return [...this.#runs.values()].filter((run) => run.isLive());
  }

  /**
   * Release a run's agent and drop it from the index.
   *
   * The agent stays in the registry after the request ends, so the registry
   * also closes it: extensions, timers, and file watchers are released here.
   * The call is safe twice, and it never emits `run.end`; the drain loop owns
   * that boundary.
   */
  async finishRun(run: RunHandle): Promise<void> {
    const finish = this.#finishers.get(run);
    if (finish === undefined) {
      throw new Error(`No run is registered for stream ${run.streamId}.`);
    }

    await finish();
  }

  /**
   * Report a run that failed before it had a stream.
   *
   * The run still emits `run.start` and `run.end`, so subscribers leave the
   * pending state and observe the failure. Callers that already persisted the
   * failed run pass their `streamId`; otherwise the registry mints one.
   */
  reportFailure(
    sessionId: string,
    failure?: string,
    streamId = generateSessionId()
  ): string {
    const token = {};

    this.#channelFor(sessionId).startRun(streamId, token);
    this.#endChannel(sessionId, token, failure);

    return streamId;
  }

  /**
   * Forget a session's channel and run index.
   *
   * Used when the session is deleted: the session no longer exists, so its
   * channel must not wait for a next run. Readers already attached are left
   * alone; their stream ends with the page unload, and an error would only make
   * a leaving page flicker.
   */
  forget(sessionId: string): void {
    this.#runs.delete(sessionId);
    this.#channels.delete(sessionId);
  }

  subscribe(
    sessionId: string,
    since?: SessionCursor
  ): ReadableStream<SessionStreamEvent<TOOLS>> {
    return this.#channelFor(sessionId).subscribe(since);
  }

  /**
   * Broadcast one transient background activity update when subscribers exist.
   *
   * Skips creating a channel when no client watches this session.
   */
  broadcastActivity(
    sessionId: string,
    activity: BackgroundActivityEvent
  ): void {
    this.#channels.get(sessionId)?.broadcastActivity(activity);
  }

  /** Whether at least one live stream subscriber currently watches this session. */
  hasSubscribers(sessionId: string): boolean {
    return this.#channels.get(sessionId)?.hasSubscribers() ?? false;
  }

  /**
   * Broadcast one transient extension signal when subscribers exist, or retain
   * it on a live Run when `retainForRun` is set.
   *
   * Skips creating a channel when no client watches this session and no Run is live.
   */
  broadcastExtensionSignal(
    sessionId: string,
    pluginId: string,
    kind: string,
    payload: JSONValue,
    options?: ExtensionSignalOptions
  ): void {
    this.#channels
      .get(sessionId)
      ?.broadcastExtensionSignal(pluginId, kind, payload, options);
  }

  /** Release the agent and drop the run if it is still the current one. */
  async #finish(run: Run<TOOLS>): Promise<void> {
    await run.release();

    // A run that a newer one replaced stays out of the index, but it still
    // releases its own agent above. Identity, not the run id: a row written
    // before per-run ids named the session, so two child runs can share one.
    if (this.#runs.get(run.sessionId) === run) {
      this.#runs.delete(run.sessionId);
    }
  }

  /** Publish one event of a run into its session channel. */
  #publish(
    sessionId: string,
    token: object,
    event: AgentStreamEvent<TOOLS>
  ): void {
    this.#channels.get(sessionId)?.publish(token, event);
  }

  /** Close a run's segment in its session channel, and drop an idle channel. */
  #endChannel(
    sessionId: string,
    token: object,
    failure: string | undefined
  ): void {
    const channel = this.#channels.get(sessionId);
    if (!channel) {
      return;
    }

    channel.endRun(token, failure);

    if (channel.isFinished) {
      this.#channels.delete(sessionId);
    }
  }

  #channelFor(sessionId: string): SessionEventChannel<TOOLS> {
    const existing = this.#channels.get(sessionId);
    if (existing) {
      return existing;
    }

    const channel = new SessionEventChannel<TOOLS>();
    this.#channels.set(sessionId, channel);

    return channel;
  }
}
