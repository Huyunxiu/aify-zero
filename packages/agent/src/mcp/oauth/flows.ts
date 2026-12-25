import type { RuntimeMcpServer } from "../runtime";

/** Pending OAuth flow timeout before it is treated as abandoned. */
const DEFAULT_TTL_MS = 10 * 60 * 1000;

type Flow = {
  server: RuntimeMcpServer;
  createdAt: number;
};

/**
 * In-memory `state` -> server snapshot map for pending loopback OAuth flows.
 */
export class McpAuthorizationFlows {
  readonly #flows = new Map<string, Flow>();
  readonly #ttlMs: number;

  constructor(options: { ttlMs?: number } = {}) {
    this.#ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  }

  register(state: string, server: RuntimeMcpServer): void {
    this.#flows.set(state, { server, createdAt: Date.now() });
  }

  take(state: string): RuntimeMcpServer | undefined {
    const flow = this.#flows.get(state);
    if (flow === undefined) {
      return undefined;
    }

    this.#flows.delete(state);

    return Date.now() - flow.createdAt > this.#ttlMs ? undefined : flow.server;
  }

  /** 某个服务器重新发起或撤销授权时，把它的旧流程一起作废。 */
  forget(serverId: string): void {
    for (const [state, flow] of this.#flows) {
      if (flow.server.id === serverId) {
        this.#flows.delete(state);
      }
    }
  }

  get size(): number {
    return this.#flows.size;
  }
}
