/** Trusted coordinates attached only after an authenticated sandbox ticket POST. */
export interface PluginRenderTicketAuthority {
  readonly sessionId: string;
  readonly installId?: string;
  readonly resourceUri?: string;
  readonly canonicalId: string;
  readonly viewId: string;
  readonly serverKey?: string;
  readonly snapshotId?: string;
  readonly rootPath?: string;
  readonly entry?: string;
  readonly trust?: "plugin" | "untrusted-content";
  readonly allowedTools?: readonly string[];
  readonly permissions?: readonly string[];
  readonly csp?: {
    readonly [key: string]: unknown;
    readonly connectDomains?: string[];
    readonly resourceDomains?: string[];
    readonly frameDomains?: string[];
  };
}

export class PluginRenderAuthority {
  readonly #authorities = new Map<string, PluginRenderTicketAuthority>();
  get(ticketId: string): PluginRenderTicketAuthority | undefined {
    return this.#authorities.get(ticketId);
  }
  set(ticketId: string, authority: PluginRenderTicketAuthority): void {
    this.#authorities.set(ticketId, authority);
  }
  delete(ticketId: string): void {
    this.#authorities.delete(ticketId);
  }
  deleteSession(sessionId: string): void {
    for (const [key, value] of this.#authorities) {
      if (value.sessionId === sessionId) {
        this.#authorities.delete(key);
      }
    }
  }
  setEnabled(canonicalId: string, enabled: boolean): void {
    for (const [key, value] of this.#authorities) {
      if (!enabled && value.canonicalId === canonicalId) {
        this.#authorities.delete(key);
      }
    }
  }
}
