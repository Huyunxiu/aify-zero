/**
 * The query keys of every Automation read.
 *
 * One module owns them, so a write invalidates the same keys a read uses. A raw
 * array at a call site would be a second spelling of the same key, and a
 * misspelled one silently keeps stale rows.
 */
export const AUTOMATION_QUERY_KEYS = {
  list: ["list_automations"] as const,
  folders: ["automation_folders"] as const,
  badge: ["automation_badge"] as const,
  sessions: (automationId: string) =>
    ["automation_sessions", automationId] as const,
} as const;

/**
 * How often the sidebar asks again.
 *
 * A firing starts a run by itself, and a run settles by itself. The page that
 * shows the count may not be the page the reader is on, so the sidebar asks on a
 * slow timer. A visible run also refreshes the same keys when it settles.
 */
export const AUTOMATION_POLL_MS = 30_000;
