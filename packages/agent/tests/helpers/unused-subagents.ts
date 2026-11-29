import type { Agent } from "../../src/agents.js";
import type { Subagents } from "../../src/extensions/capabilities.js";

/**
 * A subagent capability that no test should use.
 *
 * Assembly calls the factory, so it must return an object; every read of that
 * object fails, so a test that starts a subagent by accident cannot pass on an
 * empty stub.
 */
export const unusedSubagents = (): ((agent: Agent) => Subagents) => () =>
  new Proxy({} as Subagents, {
    get(_target, property) {
      throw new Error(
        `this test does not use subagents (read ${String(property)})`
      );
    },
  });
