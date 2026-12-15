import { createFileRoute } from "@tanstack/react-router";
import { BotArtifactsSection } from "@workspace/ui/blocks/bots/bot-artifacts-section";

export const Route = createFileRoute("/_shell/bots/$botId/settings/artifacts")({
  component: BotArtifactsSection,
});
