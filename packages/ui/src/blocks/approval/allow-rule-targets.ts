/**
 * Refreshes the lists that an Allow Rule change can affect.
 */
import type { QueryClient } from "@tanstack/react-query";
import type { AllowRuleScope } from "@workspace/agent-client";

export function invalidateAllowRuleTargets({
  botId,
  queryClient,
  scope,
  sessionId,
}: {
  readonly botId: string;
  readonly queryClient: QueryClient;
  readonly scope: AllowRuleScope | undefined;
  readonly sessionId: string | undefined;
}): void {
  if (scope === undefined) {
    return;
  }

  if (sessionId !== undefined) {
    void queryClient.invalidateQueries({
      queryKey: ["getSession", sessionId],
    });
  }
  if (scope === "project") {
    void queryClient.invalidateQueries({ queryKey: ["list_projects"] });
  }
  if (scope === "bot") {
    void queryClient.invalidateQueries({ queryKey: ["list_bots"] });
    void queryClient.invalidateQueries({ queryKey: ["bot", botId] });
  }
}
