import { createFileRoute, redirect } from "@tanstack/react-router";
import { DEFAULT_CAPABILITY_SECTION } from "@workspace/ui/blocks/capabilities/sections";

/** One section owns the plain `/capabilities` address. */
export const Route = createFileRoute("/_shell/capabilities/")({
  beforeLoad: () => {
    // The router uses a thrown redirect as control flow, not as an error.
    // oxlint-disable-next-line typescript/only-throw-error
    throw redirect({ replace: true, to: DEFAULT_CAPABILITY_SECTION });
  },
});
