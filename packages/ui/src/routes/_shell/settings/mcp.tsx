import { createFileRoute, redirect } from "@tanstack/react-router";

/** Legacy `/settings/mcp` bookmarks redirect to the Capabilities Page. */
export const Route = createFileRoute("/_shell/settings/mcp")({
  beforeLoad: () => {
    // The router uses a thrown redirect as control flow, not as an error.
    // oxlint-disable-next-line typescript/only-throw-error
    throw redirect({ replace: true, to: "/capabilities/mcp" });
  },
});
