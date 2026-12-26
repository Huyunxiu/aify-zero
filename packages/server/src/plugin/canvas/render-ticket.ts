import { randomBytes } from "node:crypto";

import { isLoopbackOrPrivateHost } from "@workspace/shared/plugin";
import type { PluginViewCsp, PluginViewTrust } from "@workspace/shared/plugin";

import type { PluginRenderTicketAuthority } from "./render-authority";

const DEFAULT_TICKET_TTL_MS = 10 * 60 * 1000;

/** Bound metadata carried by one short-lived Sandbox Proxy render ticket. */
export interface PluginRenderTicket {
  readonly ticket: string;
  readonly sessionId?: string;
  readonly installId?: string;
  readonly canonicalId: string;
  readonly viewId: string;
  readonly entry: string;
  readonly rootPath?: string;
  readonly bindingId?: string;
  readonly trust: PluginViewTrust;
  readonly serverKey?: string;
  readonly resourceUri?: string;
  readonly allowedTools?: readonly string[];
  readonly csp?: PluginViewCsp;
  readonly approvedDomains: readonly string[];
  readonly serverOrigin?: string;
  readonly htmlContent?: string;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export type PluginRenderTicketDraft = Omit<
  PluginRenderTicket,
  "ticket" | "createdAt" | "expiresAt"
>;

/** Validate and normalize one HTTPS external domain for CSP inclusion (SSRF-safe). */
export function sanitizeAllowedDomain(
  raw: string,
  hostOrigin?: string
): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") {
      return null;
    }
    if (hostOrigin !== undefined) {
      try {
        if (parsed.origin === new URL(hostOrigin).origin) {
          return null;
        }
      } catch {
        return null;
      }
    }
    if (isLoopbackOrPrivateHost(parsed.hostname)) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Compute the authoritative `Content-Security-Policy` header for one rendered Plugin View.
 *
 * - Always enforces `sandbox allow-scripts` (never `allow-same-origin`) and `default-src 'none'`.
 * - For `trust === "untrusted-content"`, forces strict zero egress (`connect-src 'none'`)
 *   and ignores declared or approved third-party domains.
 * - For `trust === "plugin"`, static `./ui/` defaults to zero egress unless declared
 *   non-local HTTPS domains are approved; dynamic `ui://` auto-allows only its own HTTPS
 *   MCP server origin plus explicitly approved non-local HTTPS domains.
 */
export function buildPluginViewCsp(input: {
  readonly trust: PluginViewTrust;
  readonly isDynamicResource: boolean;
  readonly csp?: PluginViewCsp;
  readonly serverOrigin?: string;
  readonly approvedDomains?: readonly string[];
  readonly hostOrigin?: string;
}): string {
  if (input.trust === "untrusted-content") {
    return [
      "sandbox allow-scripts",
      "default-src 'none'",
      "script-src 'unsafe-inline' 'self'",
      "style-src 'unsafe-inline' 'self'",
      "img-src data: blob: 'self'",
      "font-src data: 'self'",
      "connect-src 'none'",
      "frame-src 'none'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ].join("; ");
  }

  const connectOrigins = new Set<string>();
  const resourceOrigins = new Set<string>();
  const frameOrigins = new Set<string>();

  if (input.isDynamicResource && input.serverOrigin !== undefined) {
    const safeOrigin = sanitizeAllowedDomain(
      input.serverOrigin,
      input.hostOrigin
    );
    if (safeOrigin !== null) {
      connectOrigins.add(safeOrigin);
      resourceOrigins.add(safeOrigin);
    }
  }

  const approvedSet = new Set(
    (input.approvedDomains ?? [])
      .map((d) => sanitizeAllowedDomain(d, input.hostOrigin))
      .filter((d): d is string => d !== null)
  );

  for (const domain of input.csp?.connectDomains ?? []) {
    const safe = sanitizeAllowedDomain(domain, input.hostOrigin);
    if (safe !== null && approvedSet.has(safe)) {
      connectOrigins.add(safe);
    }
  }
  for (const domain of input.csp?.resourceDomains ?? []) {
    const safe = sanitizeAllowedDomain(domain, input.hostOrigin);
    if (safe !== null && approvedSet.has(safe)) {
      resourceOrigins.add(safe);
    }
  }
  for (const domain of input.csp?.frameDomains ?? []) {
    const safe = sanitizeAllowedDomain(domain, input.hostOrigin);
    if (safe !== null && approvedSet.has(safe)) {
      frameOrigins.add(safe);
    }
  }

  const connectSrc =
    connectOrigins.size > 0
      ? `connect-src ${[...connectOrigins].join(" ")}`
      : "connect-src 'none'";
  const imgSrc =
    resourceOrigins.size > 0
      ? `img-src data: blob: 'self' ${[...resourceOrigins].join(" ")}`
      : "img-src data: blob: 'self'";
  const fontSrc =
    resourceOrigins.size > 0
      ? `font-src data: 'self' ${[...resourceOrigins].join(" ")}`
      : "font-src data: 'self'";
  const frameSrc =
    frameOrigins.size > 0
      ? `frame-src ${[...frameOrigins].join(" ")}`
      : "frame-src 'none'";

  return [
    "sandbox allow-scripts",
    "default-src 'none'",
    `script-src 'unsafe-inline' 'self'${resourceOrigins.size > 0 ? ` ${[...resourceOrigins].join(" ")}` : ""}`,
    `style-src 'unsafe-inline' 'self'${resourceOrigins.size > 0 ? ` ${[...resourceOrigins].join(" ")}` : ""}`,
    imgSrc,
    fontSrc,
    connectSrc,
    frameSrc,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/**
 * In-memory short-lived ticket registry for Sandbox Proxy iframe loads.
 *
 * `<iframe src>` cannot send `Authorization` headers, so authenticated oRPC
 * mints an opaque random ticket bound to one view and optional session.
 */
export class PluginRenderTicketStore {
  readonly #tickets = new Map<string, PluginRenderTicket>();
  readonly #ttlMs: number;

  constructor(ttlMs = DEFAULT_TICKET_TTL_MS) {
    this.#ttlMs = ttlMs;
  }

  mint(
    input: Omit<PluginRenderTicket, "ticket" | "createdAt" | "expiresAt">
  ): PluginRenderTicket {
    this.#prune();
    const now = Date.now();
    const ticket: PluginRenderTicket = {
      ...input,
      ticket: randomBytes(24).toString("base64url"),
      createdAt: now,
      expiresAt: now + this.#ttlMs,
    };
    this.#tickets.set(ticket.ticket, ticket);
    return ticket;
  }

  deleteSession(sessionId: string): void {
    for (const [key, ticket] of this.#tickets) {
      if (ticket.sessionId === sessionId) {
        this.#tickets.delete(key);
      }
    }
  }

  /** Remove all captured HTML when a static plugin disables or updates its views. */
  revokeMatch(key: string): void {
    const [bindingId, canonicalId] = key.slice(2).split(":");
    for (const [id, ticket] of this.#tickets) {
      if (
        (ticket.bindingId ?? "") === bindingId &&
        ticket.canonicalId === canonicalId
      ) {
        this.#tickets.delete(id);
      }
    }
  }

  revokeCanonical(canonicalId: string): void {
    for (const [key, ticket] of this.#tickets) {
      if (
        ticket.canonicalId === canonicalId &&
        ticket.bindingId !== undefined
      ) {
        this.#tickets.delete(key);
      }
    }
  }

  bind(ticketId: string, authority: PluginRenderTicketAuthority): void {
    const ticket = this.#tickets.get(ticketId);
    if (ticket) {
      this.#tickets.set(ticketId, { ...ticket, ...authority });
    }
  }

  /** Lookup a valid non-expired ticket (retaining it briefly so relative sub-assets load). */
  get(ticketId: string): PluginRenderTicket | null {
    const ticket = this.#tickets.get(ticketId);
    if (!ticket) {
      return null;
    }
    if (Date.now() > ticket.expiresAt) {
      this.#tickets.delete(ticketId);
      return null;
    }
    return ticket;
  }

  #prune(): void {
    const now = Date.now();
    for (const [key, ticket] of this.#tickets.entries()) {
      if (now > ticket.expiresAt) {
        this.#tickets.delete(key);
      }
    }
  }
}
