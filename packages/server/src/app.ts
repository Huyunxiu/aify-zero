import { structuredLogger } from "@hono/structured-logger";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { OpenAPIReferencePlugin } from "@orpc/openapi/plugins";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import {
  DEFAULT_LANGUAGE,
  LANGUAGE_HEADER,
  SUPPORTED_LANGUAGES,
} from "@workspace/shared/constants";
import { getErrorCause } from "@workspace/shared/errors";
import type { Logger } from "@workspace/shared/logger";
import { logger } from "@workspace/shared/logger";
import type { EnvTable } from "@workspace/shared/web-origin";
import {
  BRAIN_HEALTH_CHALLENGE_PARAM,
  isSafeBrainHealthChallenge,
  WORKER_PROTOCOL_VERSION,
} from "@workspace/worker";
import { Hono } from "hono";
import type { MiddlewareHandler } from "hono";
import { languageDetector } from "hono/language";
import { requestId } from "hono/request-id";

import {
  registerAssetRoutes,
  registerPublicAssetRoutes,
} from "./asset/asset.route";
import { registerAttachmentRoutes } from "./attachment/attachment.route";
import type { AuthService } from "./auth";
import { registerWorkerDistRoutes } from "./computer/worker-dist.route";
import { createContext } from "./context";
import { registerDeliverableRoutes } from "./deliverable/deliverable.route";
import type { HonoEnv } from "./hono-env";
import { renderMcpAuthorizationPage } from "./mcp/oauth-callback";
import { signBrainHealthChallenge } from "./network/brain-identity";
import { registerPluginSandboxRoutes } from "./plugin/canvas/sandbox-proxy.route";
import { createAppRouter } from "./routers/index";
import { serveWorkspaceFile } from "./routers/workspace/workspace.file-route";
import type { ServerRuntime } from "./runtime";
import { registerSignInRoutes } from "./sign-in/sign-in.route";
import { mountWebApp, resolveWebRoot } from "./web-dist";

/** Options for constructing the HTTP API app around an explicit server runtime. */
export interface CreateAppOptions {
  /** Server runtime owning the Runner, stores, registries, and paths. */
  readonly runtime: ServerRuntime;
  /** Built web asset directory; `null` disables static hosting in tests. */
  readonly webRoot?: string | null;
  /** Environment table override; tests pass explicit values. */
  readonly env?: EnvTable;
  /** Optional explicit compiled `worker.mjs` path override (used by tests). */
  readonly workerBundlePath?: string;
}

/**
 * Answer one request with the identity its Access Token proves.
 *
 * 401 means "no working credential". There is no 403: that code existed to reject
 * a cookie sent from an untrusted origin, and there is no cookie any more.
 *
 * @param auth - The identity service.
 */
const authenticate =
  (auth: AuthService): MiddlewareHandler<HonoEnv> =>
  async (c, next) => {
    const identity = await auth.resolve(c.req.raw.headers);

    if (identity === undefined) {
      c.header("www-authenticate", 'Bearer realm="aify"');

      return c.json({ error: "unauthorized" }, 401);
    }

    c.set("auth", identity);

    await next();
  };

/**
 * Construct the Hono API application bound to one explicit server runtime.
 */
export const createApp = ({
  runtime,
  webRoot,
  env = process.env,
  workerBundlePath,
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

  const requireAuth = authenticate(runtime.auth);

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

  // Public entrypoints, before authentication.
  //
  // The MCP authorization loopback callback carries no token; see docs/adr/0003.
  // The two byte channels are `<img src>` addresses: a browser cannot attach a
  // header to an image request, so they answer without one.
  app.get("/api/mcp/oauth/callback", async (c) => {
    const result = await runtime.mcpHost.handleAuthorizationCallback({
      code: c.req.query("code"),
      state: c.req.query("state"),
      issuer: c.req.query("iss"),
    });

    return c.html(renderMcpAuthorizationPage(result), result.ok ? 200 : 400);
  });

  registerPublicAssetRoutes(app, {
    bots: runtime.botRepo,
    paths: runtime.paths,
  });
  // Pure-Worker pairing, bundle download, and one-line installer scripts.
  registerWorkerDistRoutes(app, {
    runtime,
    env,
    ...(workerBundlePath === undefined ? {} : { workerBundlePath }),
  });
  // Stored attachments: one address per immutable object, so no version redirect.
  registerAttachmentRoutes(app, { paths: runtime.paths });
  // Versioned Deliverable snapshots: immutable download & Range byte outlet.
  registerDeliverableRoutes(app, runtime.deliverableStore);
  registerPluginSandboxRoutes(
    app,
    runtime.pluginRenderTickets,
    runtime.pluginRenderAuthority,
    {
      deliverableStore: runtime.deliverableStore,
      builtInPlugins: runtime.builtInPlugins,
      resolveSessionWorkspace: runtime.resolveSessionWorkspace,
    }
  );

  // An Access Token covers `/api/*` only, so the app shell loads unauthenticated.
  app.use("/api/*", requireAuth);

  // The one route a Sign-in Ticket opens: the middleware checks and spends the
  // ticket, so the exchange needs no public surface of its own.
  registerSignInRoutes(app, runtime);

  // Workspace byte channel sits before the RPC fallback.
  app.get("/api/workspace/file", (c) =>
    serveWorkspaceFile(c.req.raw, {
      resolveRoots: runtime.resolveSessionWorkspace,
    })
  );

  // The owner's write channel: uploads for a form. A Bot avatar is its first
  // caller. It sits before the RPC fallback too, so neither goes through a
  // handler match first.
  registerAssetRoutes(app, {
    bots: runtime.botRepo,
    paths: runtime.paths,
  });

  // Same-origin serving removes the need for CORS. A token request carries no
  // cross-site risk, because a browser never attaches one by itself.
  app.use("/*", async (c, next) => {
    const context = await createContext({
      auth: c.var.auth,
      requestId: c.var.requestId,
      logger: c.var.logger,
      language: c.var.language,
      origin: new URL(c.req.url).origin,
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

  /**
   * Readiness probe.
   *
   * It answers without a credential: the desktop shell and remote Workers probe
   * an origin before attaching, and verify `brainId` to prevent port spoofing.
   * The body names no session and reveals no private key material.
   */
  app.get("/health", async (c) => {
    const challenge = c.req.query(BRAIN_HEALTH_CHALLENGE_PARAM)?.trim();
    if (
      challenge !== undefined &&
      challenge.length > 0 &&
      !isSafeBrainHealthChallenge(challenge)
    ) {
      return c.json({ error: "invalid_challenge" }, 400);
    }
    const identity = await runtime.brainAccess.getIdentity();
    return c.json({
      ok: true,
      brainId: identity.brainId,
      protocolVersion: WORKER_PROTOCOL_VERSION,
      pid: process.pid,
      uptime: process.uptime(),
      ...(challenge !== undefined && challenge.length > 0
        ? {
            challenge,
            signature: signBrainHealthChallenge(identity, challenge),
          }
        : {}),
    });
  });

  const resolvedWebRoot =
    webRoot === null ? undefined : (webRoot ?? resolveWebRoot(env));

  if (resolvedWebRoot !== undefined) {
    mountWebApp(app, resolvedWebRoot);
  }

  app.get("/", (c) => c.text("OK"));

  app.notFound((c) => c.text("Not Found", 404));

  return app;
};
