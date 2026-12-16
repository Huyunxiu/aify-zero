import { createFileRoute } from "@tanstack/react-router";
import { MEMORY_SCOPES } from "@workspace/agent-client";
import type { MemoryScope } from "@workspace/agent-client";
import { MemorySettings } from "@workspace/ui/blocks/settings/memory-settings";

export type MemorySettingsSearch = {
  scope?: MemoryScope;
  id?: string;
};

export const Route = createFileRoute("/_shell/settings/memory")({
  validateSearch: (search: Record<string, unknown>): MemorySettingsSearch => {
    const scope =
      typeof search.scope === "string" &&
      (MEMORY_SCOPES as readonly string[]).includes(search.scope)
        ? (search.scope as MemoryScope)
        : undefined;
    const id =
      typeof search.id === "string" && search.id.trim().length > 0
        ? search.id.trim()
        : undefined;
    return {
      ...(scope === undefined ? {} : { scope }),
      ...(id === undefined ? {} : { id }),
    };
  },
  component: MemorySettingsRoute,
});

function MemorySettingsRoute() {
  const { scope, id } = Route.useSearch();
  return <MemorySettings initialId={id} initialScope={scope} />;
}
