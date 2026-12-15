import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ArtifactPage } from "@workspace/ui/blocks/artifact-page";

export type ArtifactRouteSearch = {
  readonly revision?: number;
  readonly mode?: "preview" | "source";
};

function parseRevision(raw: unknown): number | undefined {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw > 0 ? raw : undefined;
  }
  if (typeof raw === "string" && /^\d+$/u.test(raw.trim())) {
    const parsed = Number(raw.trim());
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

function parseMode(raw: unknown): "preview" | "source" | undefined {
  return raw === "preview" || raw === "source" ? raw : undefined;
}

const ArtifactPageRoute = () => {
  const { sessionId, artifactId } = Route.useParams();
  const { revision, mode } = Route.useSearch();
  const navigate = useNavigate();

  return (
    <ArtifactPage
      artifactId={artifactId}
      initialMode={mode}
      onModeChange={(nextMode) => {
        void navigate({
          to: "/artifacts/$sessionId/$artifactId",
          params: { sessionId, artifactId },
          search: {
            ...(revision === undefined ? {} : { revision }),
            ...(nextMode === "preview" ? {} : { mode: nextMode }),
          },
          replace: true,
        });
      }}
      onPinnedRevisionChange={(nextRevision) => {
        void navigate({
          to: "/artifacts/$sessionId/$artifactId",
          params: { sessionId, artifactId },
          search: {
            ...(nextRevision === null ? {} : { revision: nextRevision }),
            ...(mode === undefined ? {} : { mode }),
          },
          replace: true,
        });
      }}
      requestedRevision={revision}
      sessionId={sessionId}
    />
  );
};

export const Route = createFileRoute("/artifacts/$sessionId/$artifactId")({
  validateSearch: (search: Record<string, unknown>): ArtifactRouteSearch => {
    const revision = parseRevision(search.revision);
    const mode = parseMode(search.mode);
    return {
      ...(revision === undefined ? {} : { revision }),
      ...(mode === undefined ? {} : { mode }),
    };
  },
  component: ArtifactPageRoute,
});
