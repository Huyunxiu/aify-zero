import { structuredLogger } from "@hono/structured-logger";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { OpenAPIReferencePlugin } from "@orpc/openapi/plugins";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { resolveApiToken } from "@workspace/shared/api-token";
import type { AuthEnv } from "@workspace/shared/auth-session";
import {
  DEFAULT_LANGUAGE,
  LANGUAGE_HEADER,
  SUPPORTED_LANGUAGES,
} from "@workspace/shared/constants";
import { getErrorCause } from "@workspace/shared/errors";
import type { Logger } from "@workspace/shared/logger";
import { logger } from "@workspace/shared/logger";
import { Hono } from "hono";
import { languageDetector } from "hono/language";
import { requestId } from "hono/request-id";

import { registerAssetRoutes } from "./asset/asset.route";
import { registerAttachmentRoutes } from "./attachment/attachment.route";
import { authenticate } from "./auth";
import {
  registerPrivateAuthRoutes,
  registerPublicAuthRoutes,
} from "./auth-routes";
import type { AuthRouteOptions } from "./auth-routes";
import type { AuthStore } from "./auth-store";
import { createContext } from "./context";
import type { HonoEnv } from "./hono-env";
import { renderMcpAuthorizationPage } from "./mcp/oauth-callback";
import { createAppRouter } from "./routers/index";
import { serveWorkspaceFile } from "./routers/workspace/workspace.file-route";
import type { ServerRuntime } from "./runtime";
import { mountWebApp, resolveWebRoot } from "./web-dist";

/** Options for constructing the HTTP API app around an explicit server runtime. */
export interface CreateAppOptions {
  /** Server runtime owning the Runner, stores, registries, and paths. */
  readonly runtime: ServerRuntime;
  /** Access Token resolver for bearer auth; tests pass a fixed value. */
  readonly apiToken?: () => string;
  /** Sign-in Session store override; defaults to `runtime.authStore`. */
  readonly authStore?: AuthStore;
  /** Trusted Origin Set allowed to present Sign-in Session cookies. */
  readonly trustedOrigins?: ReadonlySet<string>;
  /** Built web asset directory; `null` disables static hosting in tests. */
  readonly webRoot?: string | null;
  /** Environment table override; tests pass explicit values. */
  readonly env?: AuthEnv;
}

/**
 * Construct the Hono API application bound to one explicit server runtime.
 */
export const createApp = ({
  runtime,
  apiToken = resolveApiToken,
  authStore,
  trustedOrigins,
  webRoot,
  env = process.env,
}: CreateAppOptions): Hono<HonoEnv> => {
  const app = new Hono<HonoEnv>();
  const appRouter = createAppRouter(runtime);
  const apiHandler = new OpenAPIHandler(appRouter, {
    interceptors: [
      onError((error, options) => {
        options.context.logger.error(
          "orpc api handler error",
          getErrorCause(error) ?? error
        );
      }),
    ],
    plugins: [
      new OpenAPIReferencePlugin({
        schemaConverters: [new ZodToJsonSchemaConverter()],
      }),
    ],
  });
  const rpcHandler = new RPCHandler(appRouter, {
    interceptors: [
      onError((error, options) => {
        options.context.logger.error(
          "orpc rpc handler error",
          getErrorCause(error) ?? error
        );
      }),
    ],
  });

  const resolvedStore = authStore ?? runtime.authStore;
  const authOptions: AuthRouteOptions = {
    apiToken,
    authStore: resolvedStore,
    env,
    trustedOrigins,
  };
  const requireAuth = authenticate(authOptions);

  app.use(requestId());
  app.use(
    // The UI's language rides along on every oRPC call (see the oRPC links), and
    // that header is the only thing consulted: a client that says nothing gets
    // the default rather than whatever locale its browser happens to run in.
    // Nothing is cached server-side — the user's choice lives in the UI, so
    // re-reading it per request is what keeps the two in step.
    languageDetector({
      supportedLanguages: SUPPORTED_LANGUAGES,
      fallbackLanguage: DEFAULT_LANGUAGE,
      lookupFromHeaderKey: LANGUAGE_HEADER,
      order: ["header"],
      caches: false,
    })
  );
  app.use(
    structuredLogger<HonoEnv, Logger, string>({
      createLogger: (c) => logger.createLogger({ scope: c.var.requestId }),
      contextKey: "logger",
      onResponse: (_logger, c, elapsedMs) => {
        _logger.info(
          `${c.req.method} ${c.req.path} ${c.res.status} ${elapsedMs.toFixed(0)}ms`
        );
      },
      onError: (_logger, err, c, elapsedMs) =>
        _logger.error(
          `${c.req.method} ${c.req.path} ${c.res.status} ${elapsedMs.toFixed(0)}ms`,
          err
        ),
    })
  );

  // Public entrypoints before auth: login, session check, and MCP OAuth loopback callback.
  registerPublicAuthRoutes(app, authOptions);

  // MCP authorization loopback callback carries no bearer token; see docs/adr/0003.
  app.get("/api/mcp/oauth/callback", async (c) => {
    const result = await runtime.mcpHost.handleAuthorizationCallback({
      code: c.req.query("code"),
      state: c.req.query("state"),
      issuer: c.req.query("iss"),
    });

    return c.html(renderMcpAuthorizationPage(result), result.ok ? 200 : 400);
  });

  // Auth covers `/api/*` only so static assets and sign-in pages load unauthenticated.
  app.use("/api/*", requireAuth);

  // Workspace byte channel sits before the RPC fallback.
  app.get("/api/workspace/file", (c) =>
    serveWorkspaceFile(c.req.raw, {
      resolveRoots: runtime.resolveSessionWorkspace,
    })
  );

  // The owner's asset channel: bytes for `<img src>` and uploads for a form. A Bot
  // avatar is its first caller. It sits before the RPC fallback too, so neither goes
  // through a handler match first.
  registerAssetRoutes(app, { bots: runtime.botRepo, paths: runtime.paths });
  // Stored attachments: one address per immutable object, so no version redirect.
  registerAttachmentRoutes(app, { paths: runtime.paths });

  registerPrivateAuthRoutes(app, authOptions);

  // Same-origin serving removes the need for CORS; cookie requests enforce Origin/Sec-Fetch-Site.
  app.use("/*", async (c, next) => {
    const context = await createContext({
      requestId: c.var.requestId,
      logger: c.var.logger,
      language: c.var.language,
      signal: c.req.raw.signal,
    });

    const rpcResult = await rpcHandler.handle(c.req.raw, {
      context,
      prefix: "/api/rpc",
    });

    if (rpcResult.matched) {
      return c.newResponse(rpcResult.response.body, rpcResult.response);
    }

    const apiResult = await apiHandler.handle(c.req.raw, {
      context,
      prefix: "/api/openapi",
    });

    if (apiResult.matched) {
      return c.newResponse(apiResult.response.body, apiResult.response);
    }

    await next();
  });

  /** Authenticated readiness probe consumed by the desktop shell before attaching. */
  app.get("/health", requireAuth, (c) =>
    c.json({ ok: true, pid: process.pid, uptime: process.uptime() })
  );

  const resolvedWebRoot =
    webRoot === null ? undefined : (webRoot ?? resolveWebRoot(env));

  if (resolvedWebRoot !== undefined) {
    mountWebApp(app, resolvedWebRoot);
  }

  app.get("/", (c) => c.text("OK"));

  app.notFound((c) => c.text("Not Found", 404));

  return app;
};
