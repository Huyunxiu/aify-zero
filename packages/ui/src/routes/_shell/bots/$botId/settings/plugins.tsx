import { createFileRoute } from "@tanstack/react-router";
import { BotPluginsSection } from "@workspace/ui/blocks/bots/bot-plugins-section";

export const Route = createFileRoute("/_shell/bots/$botId/settings/plugins")({
  component: BotPluginsSection,
});
