/**
 * Single authoritative ripgrep resolver, re-exported from `@workspace/sandbox`
 * so the Sandbox seam and agent fallback share one binary lookup policy.
 */
export {
  getRipgrepAvailable,
  getRipgrepPath,
  resolveRipgrepPath,
} from "@workspace/sandbox";
export type { ResolveRipgrepOptions } from "@workspace/sandbox";
