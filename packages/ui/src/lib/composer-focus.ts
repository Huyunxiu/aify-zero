let pending = false;

/**
 * Ask the next Session that is not covered to focus its Composer.
 *
 * The ask is made before the route changes, because the route change is what
 * mounts that Session. The Session consumes it after the covering dialog is
 * gone, so the dialog's focus restore cannot take the caret back.
 */
export function requestComposerFocus(): void {
  pending = true;
}

/** Take a pending focus request. Each request is spent once. */
export function takeComposerFocusRequest(): boolean {
  const taken = pending;
  pending = false;
  return taken;
}
