import type { Sandbox } from "@workspace/sandbox";

/**
 * Resolve the absolute directory one shell call runs in.
 *
 * The shell tool and the approval rules must agree on this value: a rule is
 * stored against it and matched against it. Keep the expression here so the
 * execution path and the permission path cannot drift.
 */
export function resolveShellWorkdir(
  workdir: string | undefined,
  sandbox: Sandbox
): string {
  return sandbox.resolvePath(workdir ?? ".");
}
