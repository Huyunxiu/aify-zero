import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentStreamEvent } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import type { Agent } from "../../src/agents.js";
import { readLedger } from "../../src/ledger/reader.js";
import { SessionLedgerRecorder } from "../../src/ledger/recorder.js";
import { SessionEventRegistry } from "../../src/session-events.js";
import type { AgentToolSet } from "../../src/types.js";

// The registry only reads `sessionId`, `dispose`, and `abort`; the rest of the
// agent is irrelevant here.
const agentOf = (sessionId: string): Agent =>
  ({
    sessionId,
    abort: () => {},
    dispose: () => Promise.resolve(),
  }) as unknown as Agent;

const stepStart = (stepId: string): AgentStreamEvent<AgentToolSet> =>
  ({
    type: "step.start",
    turnId: "t1",
    stepId,
    createdAt: 1,
  }) as AgentStreamEvent<AgentToolSet>;

const stepDone = (stepId: string): AgentStreamEvent<AgentToolSet> =>
  ({
    type: "step.finish",
    turnId: "t1",
    stepId,
    createdAt: 2,
    status: "done",
  }) as AgentStreamEvent<AgentToolSet>;

/** A source the test drives by hand, standing in for the agent's producer. */
const source = () => {
  let controller!: ReadableStreamDefaultController<
    AgentStreamEvent<AgentToolSet>
  >;

  const stream = new ReadableStream<AgentStreamEvent<AgentToolSet>>({
    start: (controllerArg) => {
      controller = controllerArg;
    },
  });

  return {
    close: (): void => controller.close(),
    push: (event: AgentStreamEvent<AgentToolSet>): void =>
      controller.enqueue(event),
    stream,
  };
};

describe("the channel and the ledger", () => {
  test("writes the run it broadcasts, and reads it back in order", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ledger-"));
    const recorder = new SessionLedgerRecorder({
      dirOf: () => dir,
      pid: 413,
      appVersion: "0.4.1",
    });
    const registry = new SessionEventRegistry<AgentToolSet>(recorder);
    const events = source();

    const run = registry.registerRun(
      "stream-1",
      agentOf("session-1"),
      events.stream,
      { turnIds: ["u1"] }
    );

    events.push(stepStart("p1"));
    events.push(stepDone("p1"));
    events.close();
    await run.whenFinished();

    const read = await readLedger(join(dir, "ledger.jsonl"));

    expect(read.records.map((record) => record.type)).toStrictEqual([
      "note.process",
      "stream.run.start",
      "stream.run.event",
      "stream.run.event",
      "stream.run.end",
    ]);
    expect(read.records[1]).toMatchObject({ turnIds: ["u1"] });

    // The reader gets the order the live stream had: what a replay rebuilds from.
    const kinds = read.records.flatMap((record) =>
      record.type === "stream.run.event" ? [record.event.type] : []
    );
    expect(kinds).toStrictEqual(["step.start", "step.finish"]);
  });
});
