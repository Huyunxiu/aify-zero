import { createFileRoute } from "@tanstack/react-router";
import { BotMemorySection } from "@workspace/ui/blocks/bots/bot-memory-section";

export const Route = createFileRoute("/_shell/bots/$botId/settings/memory")({
  component: BotMemorySection,
});
