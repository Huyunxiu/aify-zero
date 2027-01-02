import { COMMON_ORPC_ERROR_DEFS } from "@orpc/client";
import type {
  ErrorMap as ErrorMapType,
  InferSchemaOutput,
  Schema,
} from "@orpc/server";
import { createORPCErrorConstructorMap, ORPCError } from "@orpc/server";
import type { Language } from "@workspace/shared/constants";
import z from "zod";

import { errorMessage } from "./i18n";

/**
 * The vocabulary of this API: every code it can answer with, what that code
 * means on the wire, and — where it matters — the payload that comes with it.
 *
 * This map is the single source of truth. A code that is not in here is not
 * something we promise to send, so a status and its message live next to the
 * code itself rather than in a second table that could drift away from it.
 *
 * The HTTP-level codes are oRPC's own table rather than a copy of it, so our
 * answer can never disagree with the one the transport would have given on its
 * own.
 *
 * Register an entry on a procedure with `.errors({...})` to get the typed
 * `errors` constructor map inside its handler.
 */
export const ErrorMap = {
  ...COMMON_ORPC_ERROR_DEFS,

  // App-specific codes: the ones that say something the status alone cannot.
  MODEL_NOT_FOUND: {
    status: 400,
    message: "The requested AI model was not found.",
    data: z.object({ providerId: z.string(), modelId: z.string() }),
  },
  PROVIDER_KEY_MISSING: {
    status: 400,
    message:
      "The provider key is not readable: its environment variable is empty.",
    data: z.object({ providerId: z.string(), env: z.string() }),
  },
  MODEL_UNSUPPORTED_INPUT: {
    status: 400,
    message: "The selected model does not accept this input.",
    data: z.object({ kind: z.string() }),
  },
  MODEL_LIST_FAILED: {
    status: 400,
    message: "The provider's model list could not be read.",
    data: z.object({ reason: z.string() }),
  },
  SESSION_NOT_FOUND: {
    status: 404,
    message: "The requested chat was not found.",
    data: z.object({ sessionId: z.string() }),
  },
  AUTOMATION_NOT_FOUND: {
    status: 404,
    message: "The requested Automation was not found.",
    data: z.object({ automationId: z.string() }),
  },
  AUTOMATION_MODEL_REQUIRED: {
    status: 400,
    message:
      "This Bot has no default Model. Choose a Model for this Automation.",
    data: z.object({ botId: z.string() }),
  },
  AUTOMATION_WINDOW_INVALID: {
    status: 400,
    message: "The Firing Window cannot end before it starts.",
    data: z.object({
      startsAt: z.number().nullable(),
      endsAt: z.number().nullable(),
    }),
  },
  BOT_NOT_FOUND: {
    status: 404,
    message: "The requested Bot was not found.",
    data: z.object({ botId: z.string() }),
  },
  BOT_BUSY: {
    status: 409,
    message:
      "This Bot has an active or awaiting-approval session. Wait for it to settle and try again.",
    data: z.object({ botId: z.string(), sessionId: z.string() }),
  },
  MEMORY_FILE_NOT_FOUND: {
    status: 404,
    message: "The requested memory file was not found.",
    data: z.object({ path: z.string() }),
  },
  MEMORY_FILE_EXISTS: {
    status: 409,
    message: "A memory file already exists at this path.",
    data: z.object({ path: z.string() }),
  },
  MEMORY_FILE_INVALID: {
    status: 400,
    message: "The memory file path or body is not valid.",
    data: z.object({ path: z.string(), reason: z.string() }),
  },
  MEMORY_PINNED_PROTECTED: {
    status: 403,
    message: "Pinned memory cannot be modified by Dreaming.",
    data: z.object({ scope: z.string(), path: z.string() }),
  },
  MEMORY_DREAM_BUSY: {
    status: 409,
    message: "Another Dreaming run is already active for this scope.",
    data: z.object({
      scope: z.string(),
      scopeId: z.string(),
    }),
  },
  CANNOT_DELETE_DEFAULT_BOT: {
    status: 400,
    message: "The built-in Bot cannot be deleted.",
    data: z.object({ botId: z.string() }),
  },
  COMPUTER_NOT_FOUND: {
    status: 404,
    message: "The requested Computer was not found.",
    data: z.object({ computerId: z.string() }),
  },
  CANNOT_DELETE_LOCAL_COMPUTER: {
    status: 400,
    message: "The built-in Local Computer cannot be deleted.",
    data: z.object({ computerId: z.string() }),
  },
  COMPUTER_UNAVAILABLE: {
    status: 409,
    message: "The target Computer is not online.",
    data: z.object({ computerId: z.string(), status: z.string() }),
  },
  COMPUTER_BUSY: {
    status: 409,
    message:
      "This Computer has an active or awaiting-approval session. Finish or stop it before deleting.",
    data: z.object({ computerId: z.string(), sessionId: z.string() }),
  },
  PAIRING_CODE_INVALID: {
    status: 401,
    message: "The Pairing Code is invalid, expired, or has already been used.",
  },
  WORKER_BUNDLE_UNAVAILABLE: {
    status: 503,
    message: "The Worker bundle is not available on this Brain server.",
  },
  ISOLATION_TIER_UNSUPPORTED: {
    status: 400,
    message: "The requested Isolation Tier is not supported on this Computer.",
    data: z.object({
      computerId: z.string(),
      tier: z.string(),
      supported: z.array(z.string()),
    }),
  },
  PROJECT_NOT_FOUND: {
    status: 404,
    message: "The requested project was not found.",
    data: z.object({ projectId: z.string() }),
  },
  PROJECT_DIR_EXISTS: {
    status: 409,
    message: "A project already uses this directory.",
    data: z.object({ primaryDir: z.string() }),
  },
  PROJECT_DIR_INVALID: {
    status: 400,
    message: "The project directory is not valid on the target Computer.",
    data: z.object({
      computerId: z.string(),
      path: z.string(),
      reason: z.string(),
    }),
  },
  MCP_SERVER_DUPLICATE: {
    status: 409,
    message: "Two MCP servers share the same id or name.",
    data: z.object({
      kind: z.enum(["duplicate-id", "duplicate-name"]),
      value: z.string(),
    }),
  },
  MCP_SERVER_NOT_FOUND: {
    status: 404,
    message: "The requested MCP server was not found.",
    data: z.object({ id: z.string() }),
  },
  NOTHING_TO_FORK: {
    status: 400,
    message: "This chat has nothing to fork.",
  },
  TURN_NOT_FOUND: {
    status: 404,
    message: "The requested turn was not found.",
    // `turnId` is optional because the throw site has no id to name when the
    // client asked for the branch as a whole and there is nothing in it.
    data: z.object({ sessionId: z.string(), turnId: z.string().optional() }),
  },
  FORK_WOULD_CUT_PENDING_WORK: {
    status: 400,
    message: "This turn cuts a background unit whose report is not here yet.",
    data: z.object({ sessionId: z.string(), turnId: z.string() }),
  },
  TURN_NOT_FORKABLE: {
    status: 400,
    message: "This turn cannot be forked from.",
    data: z.object({ sessionId: z.string(), turnId: z.string() }),
  },
  INBOX_ITEM_NOT_FOUND: {
    status: 409,
    message: "This queued item was already claimed or removed.",
    data: z.object({ sessionId: z.string(), itemId: z.string() }),
  },
  SESSION_BUSY: {
    status: 409,
    message:
      "This chat is busy. Wait for the current turn to finish and try again.",
    data: z.object({
      sessionId: z.string(),
      reason: z.enum(["running", "wait_review", "compacting"]).optional(),
    }),
  },
  SESSION_NOT_RUNNABLE: {
    status: 409,
    message: "This chat cannot be advanced by the runner.",
    data: z.object({
      sessionId: z.string(),
      kind: z.enum(["main", "subagent", "side", "automation"]),
    }),
  },
  SESSION_NOT_SIDE: {
    status: 409,
    message: "This chat is not a side session.",
    data: z.object({
      sessionId: z.string(),
      kind: z.enum(["main", "subagent", "side", "automation"]),
    }),
  },
  NOTHING_TO_COMPACT: {
    status: 400,
    message: "There is not enough history to compact yet.",
  },
  COMPACTION_FAILED: {
    status: 502,
    message: "The context could not be compacted. The history is unchanged.",
    data: z.object({ reason: z.string() }),
  },

  // 工作区文件：路径不存在、越界、类型不符、内容超限。
  WORKSPACE_NOT_FOUND: {
    status: 404,
    message: "The requested file or directory was not found.",
    data: z.object({ path: z.string() }),
  },
  WORKSPACE_OUTSIDE: {
    status: 403,
    message: "The path is outside the workspace.",
    data: z.object({ path: z.string() }),
  },
  WORKSPACE_NOT_TEXT: {
    status: 415,
    message: "The file is not UTF-8 text.",
    data: z.object({ path: z.string() }),
  },
  WORKSPACE_NOT_REGULAR_FILE: {
    status: 400,
    message: "The path is not a regular file.",
    data: z.object({
      path: z.string(),
      kind: z.enum(["directory", "symlink", "other"]),
    }),
  },
  WORKSPACE_NOT_DIRECTORY: {
    status: 400,
    message: "The path is not a directory.",
    data: z.object({
      path: z.string(),
      kind: z.enum(["file", "symlink", "other"]),
    }),
  },
  WORKSPACE_TOO_LARGE: {
    status: 413,
    message: "The response would exceed the size limit.",
    data: z.object({ path: z.string(), limit: z.number() }),
  },
  DELIVERABLE_NOT_FOUND: {
    status: 404,
    message: "The requested Deliverable was not found.",
    data: z.object({ deliverableId: z.string() }),
  },
  DELIVERABLE_REVISION_NOT_FOUND: {
    status: 404,
    message: "The requested Deliverable revision was not found.",
    data: z.object({ deliverableId: z.string(), revisionId: z.string() }),
  },
  DELIVERABLE_RESTORE_NO_TARGET: {
    status: 400,
    message:
      "This Deliverable revision has no original workspace path. Specify a target path to restore it.",
    data: z.object({ deliverableId: z.string(), revisionId: z.string() }),
  },
  PLUGIN_NOT_FOUND: {
    status: 404,
    message: "The requested Install Record was not found.",
    data: z.object({ installId: z.string() }),
  },
  PLUGIN_DIRECTORY_NOT_FOUND: {
    status: 404,
    message: "The requested Plugin directory was not found.",
    data: z.object({ path: z.string() }),
  },
  PLUGIN_ALREADY_INSTALLED: {
    status: 409,
    message: "This Plugin is already installed.",
    data: z.object({ canonicalId: z.string() }),
  },
  PLUGIN_PATH_CONTAINMENT_VIOLATION: {
    status: 400,
    message: "A Plugin path reference escapes the package root.",
    data: z.object({ path: z.string(), reason: z.string() }),
  },
  PLUGIN_MANIFEST_INVALID: {
    status: 400,
    message: "The Plugin Manifest is invalid.",
    data: z.object({ code: z.string(), reason: z.string() }),
  },
  PLUGIN_UNSUPPORTED_VERSION: {
    status: 400,
    message:
      "This Plugin requires a newer version of Aify Zero. Upgrade Aify Zero to load it.",
    data: z.object({ code: z.string(), reason: z.string() }),
  },
  PLUGIN_NO_PHASE1_CAPABILITIES: {
    status: 400,
    message:
      "This Plugin declares no supported capabilities (Skills, MCP Servers, Plugin Hooks, or registry dependencies) and cannot be installed.",
    data: z.object({ path: z.string(), reason: z.string() }),
  },
  REGISTRY_NOT_FOUND: {
    status: 404,
    message: "The requested Registry was not found.",
    data: z.object({ identifier: z.string() }),
  },
  REGISTRY_ALREADY_EXISTS: {
    status: 409,
    message: "A Registry with this namespace already exists.",
    data: z.object({ namespace: z.string() }),
  },
  REGISTRY_PRESET_READONLY: {
    status: 400,
    message: "Built-in Registry presets cannot be deleted or redirected.",
    data: z.object({ namespace: z.string() }),
  },
  REGISTRY_AUTH_INVALID: {
    status: 400,
    message: "The Registry authentication header configuration is invalid.",
    data: z.object({ reason: z.string() }),
  },
  REGISTRY_UNAVAILABLE: {
    status: 502,
    message: "The Registry could not be reached and no cached index exists.",
    data: z.object({ namespace: z.string(), reason: z.string() }),
  },
  REGISTRY_ITEM_NOT_FOUND: {
    status: 404,
    message: "The requested Registry Item was not found.",
    data: z.object({ identifier: z.string() }),
  },
  PLUGIN_PIN_INVALID: {
    status: 400,
    message: "The requested version or commit pin is not an immutable lock.",
    data: z.object({ canonicalId: z.string(), reason: z.string() }),
  },
  PLUGIN_INTEGRITY_MISMATCH: {
    status: 400,
    message: "The downloaded package failed integrity verification.",
    data: z.object({
      canonicalId: z.string(),
      expected: z.string(),
      actual: z.string(),
    }),
  },
  PLUGIN_DISTRIBUTION_UNSUPPORTED: {
    status: 400,
    message:
      "The selected MCP Server distribution is not available on this host.",
    data: z.object({
      canonicalId: z.string(),
      distribution: z.string(),
      reason: z.string(),
    }),
  },
  PLUGIN_DEPENDENCY_CYCLE: {
    status: 400,
    message: "A circular registry dependency was detected.",
    data: z.object({ cycle: z.array(z.string()) }),
  },
  PLUGIN_DEPENDENCY_CONFLICT: {
    status: 409,
    message: "A registry dependency version conflict blocks installation.",
    data: z.object({
      canonicalId: z.string(),
      reason: z.string(),
      conflictingPlugins: z.array(z.string()),
    }),
  },
  PLUGIN_HAS_DEPENDENTS: {
    status: 409,
    message:
      "This Install Record is still required by other installed Plugins.",
    data: z.object({
      installId: z.string(),
      dependents: z.array(z.string()),
    }),
  },
  PLUGIN_CONFIG_INVALID: {
    status: 400,
    message: "The Plugin configuration value is invalid.",
    data: z.object({
      canonicalId: z.string(),
      key: z.string().optional(),
      reason: z.string(),
    }),
  },
  PLUGIN_SECRET_INVALID: {
    status: 400,
    message: "The Managed Secret binding or transport is invalid.",
    data: z.object({
      canonicalId: z.string().optional(),
      key: z.string().optional(),
      reason: z.string(),
    }),
  },
  PLUGIN_SECRET_MASTER_KEY_INVALID: {
    status: 500,
    message: "The Managed Secret master key is invalid.",
    data: z.object({
      reason: z.string(),
    }),
  },
  WORKSPACE_TRUST_MANIFEST_INVALID: {
    status: 400,
    message: "The repository .aify-zero/plugins.json file is invalid.",
    data: z.object({
      primaryDir: z.string(),
      reason: z.string(),
    }),
  },
  PLUGIN_UPGRADE_UNSUPPORTED: {
    status: 400,
    message:
      "This Install Record does not support managed upgrade or rollback.",
    data: z.object({
      installId: z.string(),
      reason: z.string(),
    }),
  },
  PLUGIN_PROJECT_RANGE_CONFLICT: {
    status: 409,
    message:
      "A trusted Project manifest restricts this Plugin to an incompatible version range.",
    data: z.object({
      canonicalId: z.string(),
      projects: z.array(
        z.object({
          projectId: z.string(),
          projectName: z.string(),
          declaredRange: z.string().optional(),
        })
      ),
    }),
  },
  PLUGIN_ROLLBACK_UNAVAILABLE: {
    status: 400,
    message: "No healthy previous Install Revision is available for rollback.",
    data: z.object({
      installId: z.string(),
      reason: z.string(),
    }),
  },
  PLUGIN_ROLLBACK_BLOCKED: {
    status: 409,
    message:
      "Rolling back this Plugin conflicts with another installed Plugin's dependency constraint.",
    data: z.object({
      installId: z.string(),
      blockingPlugins: z.array(z.string()),
      reason: z.string(),
    }),
  },
  PLUGIN_QUARANTINED: {
    status: 409,
    message:
      "This Plugin failed integrity verification and has been quarantined.",
    data: z.object({
      installId: z.string(),
      canonicalId: z.string(),
      reason: z.string(),
    }),
  },
  PLUGIN_GUARD_HOOK_CONFIRM_REQUIRED: {
    status: 400,
    message:
      "Disabling a fail-closed guard Plugin Hook requires explicit confirmation.",
    data: z.object({
      installId: z.string(),
      hookKeys: z.array(z.string()),
    }),
  },
} satisfies ErrorMapType;

/** Every code above, i.e. the whole set a throw site may use. */
export type ErrorCode = keyof typeof ErrorMap;

/**
 * The payload a code carries, read back out of the schema `ErrorMap` declares
 * for it — `unknown` for a code that declares none.
 */
export type ErrorDataOf<TCode extends ErrorCode> =
  (typeof ErrorMap)[TCode] extends {
    data: infer TSchema extends Schema<any, any>;
  }
    ? InferSchemaOutput<TSchema>
    : unknown;

/** Imperative constructors for the codes above, e.g. `throw errors.MODEL_NOT_FOUND({ data: { model } })`. */
export const errors = createORPCErrorConstructorMap(ErrorMap);

export type ApiErrorOptions<TCode extends ErrorCode = ErrorCode> = {
  /** Overrides the message the code declares. Rarely needed. */
  message?: string;
  /** The underlying failure, kept for the server-side log. */
  cause?: unknown;
  /** Structured payload handed to the client, e.g. the id that was missing. */
  data?: ErrorDataOf<TCode>;
};

/**
 * What application code throws: plain `Error` semantics, so anything below the
 * oRPC layer — repositories, helpers, middleware — can raise one without
 * importing oRPC. `toORPCError` is the way out, and whoever sits at the
 * transport boundary calls it.
 *
 * The code alone decides what the error means: `status` and the default
 * `message` are read back out of `ErrorMap` rather than passed in, so a code
 * and its HTTP answer can never drift apart. A `message` in the options
 * overrides that default, for the few cases where the caller knows better.
 *
 * Which message the client ends up reading follows from who wrote it. An
 * explicit one is the caller's own words — it says something the code cannot,
 * and there is no translation for it — so it goes out verbatim. An error that
 * inherits the default goes out translated, in the language the request asked
 * for (see `getLocalizedMessage`). `this.message` is always the authored one,
 * so the server's own log reads the same whoever asked.
 *
 * Everything after the code travels in one options object rather than in
 * positional arguments, so a call site that only carries `data` does not have
 * to say anything about the message it is happy to inherit:
 *
 *   throw new ApiError("MODEL_NOT_FOUND", { data: { model } });
 *
 * The code is the type parameter, and the payload follows from it: `data` is
 * typed by the schema `ErrorMap` declares for that code, so the call above is
 * an `ApiError<"MODEL_NOT_FOUND">` whose `data` is `{ model: string }` — the
 * same schema the client's error type is derived from. A code that declares no
 * schema, such as `NOTHING_TO_FORK`, has nothing to check against and takes
 * `data: unknown`.
 *
 * `data` is optional at every call site, so an error that carries nothing
 * beyond its code is just `new ApiError("NOTHING_TO_FORK")`. The property says
 * as much by being `| undefined`, hence `error.data?.model` where it is read.
 */
export class ApiError<TCode extends ErrorCode = ErrorCode> extends Error {
  readonly code: TCode;
  readonly data: ErrorDataOf<TCode> | undefined;

  /**
   * The message the call site wrote, if it wrote one. Kept apart from
   * `message` rather than compared against the code's default, so passing the
   * very same string as the default still counts as the caller's own words.
   */
  private readonly ownMessage: string | undefined;

  constructor(code: TCode, options: ApiErrorOptions<TCode> = {}) {
    super(options.message ?? ErrorMap[code].message, { cause: options.cause });
    this.name = "ApiError";
    this.code = code;
    this.data = options.data;
    this.ownMessage = options.message;
  }

  get status(): number {
    return ErrorMap[this.code].status;
  }

  /**
   * What the client reads: the caller's own message when there is one, and
   * otherwise what this code says in `language`.
   */
  getLocalizedMessage(language: Language): string {
    return this.ownMessage ?? errorMessage(language, this.code);
  }

  /**
   * The wire form of this error: same code, status and data, with the
   * `ApiError` kept as `cause` so the server log still points back at the
   * throw site. The payload type travels with it, and the message is the one
   * `language` asks for.
   */
  toORPCError(
    language: Language
  ): ORPCError<TCode, ErrorDataOf<TCode> | undefined> {
    return new ORPCError(this.code, {
      message: this.getLocalizedMessage(language),
      status: this.status,
      data: this.data,
      cause: this,
    });
  }
}
