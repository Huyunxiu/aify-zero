import type { RouterClient } from "@orpc/server";

import { t } from "../i18n";
import { publicProcedure } from "../index";
import type { ServerRuntime } from "../runtime";
import { createAuthRouter } from "./auth/auth.router";
import { createAutomationRouter } from "./automation/automation.router";
import { createBotRouter } from "./bot/bot.router";
import { createComputerRouter } from "./computer/computer.router";
import { createDeliverableRouter } from "./deliverable/deliverable.router";
import { createMcpRouter } from "./mcp/mcp.router";
import { createMemoryRouter } from "./memory/memory.router";
import { createNetworkRouter } from "./network/network.router";
import { createOutboxRouter } from "./outbox/outbox.router";
import { createPluginRouter } from "./plugin/plugin.router";
import { createProjectRouter } from "./project/project.router";
import { createRegistryRouter } from "./registry/registry.router";
import { createReviewRouter } from "./review/review.router";
import { createRunnerRouter } from "./runner/runner.router";
import { createSessionRouter } from "./session/session.router";
import { createSettingsRouter } from "./settings/settings.router";
import { createSkillRouter } from "./skill/skill.router";
import { createTimerRouter } from "./timer/timer.router";
import { createWorkspaceRouter } from "./workspace/workspace.router";

/** Assemble the full oRPC router tree bound to one server runtime instance. */
export function createAppRouter(runtime: ServerRuntime) {
  return {
    deliverable: createDeliverableRouter(runtime),
    auth: createAuthRouter(runtime),
    automation: createAutomationRouter(runtime),
    bot: createBotRouter(runtime),
    computer: createComputerRouter(runtime),
    mcp: createMcpRouter(runtime),
    memory: createMemoryRouter(runtime),
    network: createNetworkRouter(runtime),
    outbox: createOutboxRouter(runtime),
    plugin: createPluginRouter(runtime),
    project: createProjectRouter(runtime),
    registry: createRegistryRouter(runtime),
    review: createReviewRouter(runtime),
    runner: createRunnerRouter(runtime),
    skill: createSkillRouter(runtime),
    session: createSessionRouter(runtime),
    setting: createSettingsRouter(runtime),
    timer: createTimerRouter(runtime),
    workspace: createWorkspaceRouter(runtime),
    healthCheck: publicProcedure.handler(() => "OK"),
    // Answers with the name of the language it was asked in — a round trip that
    // says which language the server just read off the request.
    lang: publicProcedure.handler((c) => ({
      message: t(c.context.language, "lang.displayName"),
    })),
  };
}

export type AppRouter = ReturnType<typeof createAppRouter>;
export type AppRouterClient = RouterClient<AppRouter>;
