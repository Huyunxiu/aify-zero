/**
 * Keeps a switch over a closed union exhaustive: a new member fails the build
 * here instead of falling through at run time.
 */
export function assertNever(value: never): never {
  throw new Error(`Unexpected value: ${String(value)}`);
}
