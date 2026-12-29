import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { client } from "../../lib/transport/orpc";
import type { AgentSkill } from "./editor";

/**
 * The skills one Bot and Project expose to a Composer.
 *
 * A session and an Automation resolve them through the same query. The query
 * key matches the invalidation key the Capabilities page uses, so a change to
 * a skill reaches both Composer surfaces.
 */
export function useComposerSkills({
  botId,
  projectId,
  sessionId,
}: {
  botId: string;
  projectId?: string | null;
  sessionId?: string;
}): {
  skills: AgentSkill[];
  isReady: boolean;
} {
  const project = projectId ?? undefined;
  const query = useQuery({
    queryKey: ["listSessionResources", sessionId, botId, project],
    queryFn: async () =>
      await client.session.listSessionResources({
        sessionId: sessionId ?? "",
        botId,
        ...(project === undefined ? {} : { projectId: project }),
      }),
  });

  const skills = useMemo(
    () =>
      query.data?.skills.map((entry) => ({
        ...entry,
        type: "skill" as const,
      })) ?? [],
    [query.data?.skills]
  );

  return {
    skills,
    isReady: query.isSuccess,
  };
}
