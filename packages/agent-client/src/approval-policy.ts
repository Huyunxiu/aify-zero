/**
 * The ask posture of one session.
 *
 * The client selects it, the server stores it, the agent reads it: three parties
 * share the values, so they live in the protocol package. It answers only "do we ask"; the Sandbox decides what is possible.
 */
export type ApprovalPolicy = "readonly" | "edit" | "auto" | "unrestricted";

/** Use it when nobody selected a value. Edit passes workspace edits and asks before commands or outside writes. */
export const DEFAULT_APPROVAL_POLICY: ApprovalPolicy = "edit";

/** From the strictest to the loosest. The UI lists them in this order, with the safest class on top. */
export const APPROVAL_POLICIES = [
  "readonly",
  "edit",
  "auto",
  "unrestricted",
] as const satisfies readonly ApprovalPolicy[];
