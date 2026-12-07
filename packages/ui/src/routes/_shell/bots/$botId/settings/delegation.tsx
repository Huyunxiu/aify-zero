import { createFileRoute } from "@tanstack/react-router";
import { BotDelegationSection } from "@workspace/ui/blocks/bots/bot-delegation-section";

export const Route = createFileRoute("/_shell/bots/$botId/settings/delegation")(
  {
    component: BotDelegationSection,
  }
);
