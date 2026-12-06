/**
 * The Context Occupancy rule, re-exported for the interface.
 *
 * The rule lives in the shared metrics module so the server and the interface
 * read one definition. The interface keeps this path for the reader that asks
 * the Composer how full the window is.
 */
export { contextUsedTokens } from "@workspace/agent-client";
