import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { DeliverablePage } from "@workspace/ui/blocks/preview/deliverable-page";

export type OutputRouteSearch = {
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

const OutputPageRoute = () => {
  const { sessionId, deliverableId } = Route.useParams();
  const { revision, mode } = Route.useSearch();
  const navigate = useNavigate();

  return (
    <DeliverablePage
      deliverableId={deliverableId}
      initialMode={mode}
      onModeChange={(nextMode) => {
        void navigate({
          to: "/outputs/$sessionId/$deliverableId",
          params: { sessionId, deliverableId },
          search: {
            ...(revision === undefined ? {} : { revision }),
            ...(nextMode === "preview" ? {} : { mode: nextMode }),
          },
          replace: true,
        });
      }}
      onPinnedRevisionChange={(nextRevision) => {
        void navigate({
          to: "/outputs/$sessionId/$deliverableId",
          params: { sessionId, deliverableId },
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

export const Route = createFileRoute("/outputs/$sessionId/$deliverableId")({
  validateSearch: (search: Record<string, unknown>): OutputRouteSearch => {
    const revision = parseRevision(search.revision);
    const mode = parseMode(search.mode);
    return {
      ...(revision === undefined ? {} : { revision }),
      ...(mode === undefined ? {} : { mode }),
    };
  },
  component: OutputPageRoute,
});
