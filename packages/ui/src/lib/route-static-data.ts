/** A route that covers the session: the session stays alive behind it. */
declare module "@tanstack/router-core" {
  interface StaticDataRouteOption {
    /**
     * Whether the reader can see the session while this route is active.
     *
     * A covering route paints over the session instead of replacing it. The
     * session keeps streaming and keeps its draft; it is only not read, and not
     * reachable by a pointer.
     */
    coversSession?: boolean;
    /**
     * Whether this route takes the whole main pane from the session.
     *
     * A hiding route is a full screen of its own — the Automations page — so it
     * is drawn beside the sidebar and not over the session. The session stays
     * mounted but hidden, so coming back keeps its stream and its draft.
     */
    hidesSession?: boolean;
  }
}

/**
 * The one statement a covering route makes. Spelled once so a route cannot
 * misspell the field and still type-check.
 */
export const COVERS_SESSION = { coversSession: true } as const;

/**
 * The one statement a hiding route makes.
 *
 * A hiding route is not a covering one: an overlay covers, a page takes the pane.
 */
export const HIDES_SESSION = { hidesSession: true } as const;

type RouteMatch = {
  readonly staticData?: {
    readonly coversSession?: boolean;
    readonly hidesSession?: boolean;
  };
};

/**
 * Whether a matched route covers the session.
 *
 * The rule lives on the routes that cover, not on the shell that asks: a new
 * section under `/settings` inherits the answer from its layout route.
 */
export const isCoveringMatch = (match: RouteMatch): boolean =>
  match.staticData?.coversSession === true;

/**
 * Whether a matched route takes the main pane from the session.
 *
 * The shell keeps the session mounted and hides it, so the page that wins the
 * pane never unmounts a running stream.
 */
export const isHidingMatch = (match: RouteMatch): boolean =>
  match.staticData?.hidesSession === true;
