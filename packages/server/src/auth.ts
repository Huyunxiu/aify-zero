import { randomBytes } from "node:crypto";
/**
 * Identity: one Operator, one Access Token per device.
 *
 * Better Auth owns the credential. It is never mounted as HTTP routes: this app
 * has no sign-up, no password, no OAuth callback and no cookie, so every Better
 * Auth call happens in-process through `auth.api`. That removes the public route
 * surface an auth library normally adds.
 *
 * A request proves who it is with `Authorization: Bearer <Access Token>`. The key
 * plugin resolves the token to the Operator and mocks a session for it, so the
 * session id in the result is the Access Token id: a request can tell which
 * device it came from.
 *
 * The token is stored hashed. A copy of the database file does not yield a
 * working credential.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { apiKey } from "@better-auth/api-key";
import {
  auth_account_table,
  auth_api_key_table,
  auth_session_table,
  auth_user_table,
  auth_verification_table,
} from "@workspace/db";
import type { Database } from "@workspace/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { and, eq, isNotNull, isNull } from "drizzle-orm";

/** Environment variable that supplies the signing secret instead of the file. */
export const AUTH_SECRET_ENV = "AIFY_AUTH_SECRET";

/** File under the data directory that holds the signing secret. */
export const AUTH_SECRET_FILE = "auth-secret";

/** The one Operator. An Access Token always resolves to this subject. */
export const OPERATOR_ID = "operator";

/**
 * Better Auth requires an email and this product has no mailbox.
 *
 * The value is a placeholder. Nothing sends to it and nothing verifies it; it
 * exists because the `user` model demands a unique address.
 */
export const OPERATOR_EMAIL = "operator@aify.local";

const OPERATOR_NAME = "Operator";

const SECRET_BYTES = 32;

/**
 * The longest name a credential may carry.
 *
 * A name labels a device or a Sign-in Ticket, and a standalone server names its
 * ticket after `os.hostname()`. The limit must not be shorter than a host name.
 */
export const ACCESS_TOKEN_NAME_MAX_LENGTH = 60;

/**
 * How long a Sign-in Ticket lives, in seconds.
 *
 * Ten minutes is long enough to carry the address to a phone and short enough
 * that a credential left in a log stops working while nobody is looking.
 */
export const SIGN_IN_TICKET_TTL_SECONDS = 600;

const SECONDS_PER_DAY = 86_400;

/** One credential that proves a request comes from the Operator. */
export interface AuthIdentity {
  readonly kind: "access-token";
  /** The Access Token that proved it. The settings screen names devices by it. */
  readonly tokenId: string;
  readonly userId: string;
}

/** What the settings screen shows for one Access Token. */
export interface AccessTokenSummary {
  readonly createdAt: Date;
  readonly id: string;
  readonly lastRequest: Date | null;
  readonly name: string | null;
  /** The first characters of the token, kept in clear so devices differ by eye. */
  readonly start: string | null;
}

/** A freshly minted token. The clear value appears once and is never stored. */
export interface MintedAccessToken {
  readonly id: string;
  readonly token: string;
}

export interface AuthServiceOptions {
  /** Root directory that holds the secret file. */
  readonly dataDir: string;
  /** Caller-owned database handle, already migrated. */
  readonly db: Database;
  /** Environment table override; tests pass explicit values. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Identity for this machine: the Operator, their tokens, and token resolution. */
export interface AuthService {
  /** Resolve the identity of a request, or `undefined` when it carries none. */
  resolve(headers: Headers): Promise<AuthIdentity | undefined>;
  /** Create the Operator row when it is absent and return its id. */
  ensureOperator(): Promise<string>;
  /** Mint one Access Token. It never expires; the owner revokes it instead. */
  mintAccessToken(name: string): Promise<MintedAccessToken>;
  /** Mint one Sign-in Ticket: replaces a device in ten minutes, once. */
  mintSignInTicket(name: string): Promise<MintedAccessToken>;
  /**
   * Exchange a ticket this request just spent for one Access Token.
   *
   * @param input - The credential id the request proved, and the device name.
   * @returns The new token, or `undefined` when the credential is not a ticket.
   */
  redeemSignInTicket(input: {
    readonly name?: string;
    readonly tokenId: string;
  }): Promise<MintedAccessToken | undefined>;
  /** List Access Tokens, oldest first. */
  listAccessTokens(): Promise<AccessTokenSummary[]>;
  /** Revoke one Access Token. Revocation applies to the next request. */
  revokeAccessToken(id: string): Promise<void>;
  /** True when any Access Token exists; a ticket does not count as one. */
  hasAccessTokens(): Promise<boolean>;
  /**
   * Resolve the signing secret, creating the file when needed.
   *
   * Call it once during startup. The secret signs what Better Auth signs; it does
   * not key the stored token hash, so replacing it leaves every Access Token
   * working.
   */
  ready(): Promise<void>;
}

/**
 * A row is a Sign-in Ticket when it expires, and an Access Token when it does
 * not. This is the only place that decides, so the two can never drift apart.
 */
const accessTokenOnly = isNull(auth_api_key_table.expiresAt);
const signInTicketOnly = isNotNull(auth_api_key_table.expiresAt);

/** One device name: trimmed, and no longer than the settings screen accepts. */
const normaliseName = (name: string, fallback: string): string => {
  const label = name.trim().slice(0, ACCESS_TOKEN_NAME_MAX_LENGTH);

  return label === "" ? fallback : label;
};

const secretPath = (dataDir: string): string =>
  path.join(dataDir, AUTH_SECRET_FILE);

const createSecret = (): string =>
  randomBytes(SECRET_BYTES).toString("base64url");

const readSecretFile = (file: string): string | undefined => {
  try {
    const value = readFileSync(file, "utf-8").trim();

    return value === "" ? undefined : value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }

    throw error;
  }
};

/**
 * Read the signing secret, or mint one when the file is absent.
 *
 * @param options - Data directory and environment table.
 */
const resolveSecret = ({
  dataDir,
  env,
}: {
  readonly dataDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): string => {
  const configured = env[AUTH_SECRET_ENV]?.trim();

  if (configured !== undefined && configured !== "") {
    return configured;
  }

  const file = secretPath(dataDir);
  const existing = readSecretFile(file);

  if (existing !== undefined) {
    return existing;
  }

  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });

  const created = createSecret();

  try {
    writeFileSync(file, `${created}\n`, {
      encoding: "utf-8",
      flag: "wx",
      mode: 0o600,
    });

    return created;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }

    // Another process won the race; the secret on disk is the one in force.
    const raced = readSecretFile(file);

    if (raced === undefined) {
      throw error;
    }

    return raced;
  }
};

/**
 * Strip the `Bearer ` prefix and return the token, or `null`.
 *
 * The header is the only carrier: one spelling for the desktop, the browser and
 * the phone, and no cookie anywhere.
 */
const readBearer = (headers: Headers | undefined): string | null => {
  const match = /^Bearer\s+(.+)$/i.exec(headers?.get("authorization") ?? "");
  const token = match?.[1]?.trim();

  return token === undefined || token === "" ? null : token;
};

/** The table map Better Auth reads. Model names stay Better Auth's own. */
const drizzleSchema = {
  account: auth_account_table,
  apikey: auth_api_key_table,
  session: auth_session_table,
  user: auth_user_table,
  verification: auth_verification_table,
} as const;

const createInstance = (db: Database, secret: string) =>
  betterAuth({
    baseURL: "http://localhost",
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema: drizzleSchema,
    }),
    emailAndPassword: { enabled: false },
    secret,
    plugins: [
      apiKey({
        references: "user",
        // Nobody reads metadata: the token IS the identity here.
        enableMetadata: false,
        // The plugin caps a name at 32 characters of its own accord, which is
        // shorter than a host name — and a standalone server names its ticket
        // after `os.hostname()`. One cap, so the schema and the plugin agree.
        maximumNameLength: ACCESS_TOKEN_NAME_MAX_LENGTH,
        // An Access Token never expires; the owner revokes it instead. A
        // Sign-in Ticket always does, and ten minutes is below the one-day
        // floor this option sets unless it is lowered here. The floor only
        // applies to a key that asks for an expiry, so long-lived tokens are
        // untouched.
        keyExpiration: {
          defaultExpiresIn: null,
          minExpiresIn: SIGN_IN_TICKET_TTL_SECONDS / SECONDS_PER_DAY,
        },
        // Counting every request would write to SQLite on every call.
        rateLimit: { enabled: false },
        // The key mocks a session so key management works without a cookie.
        // That is the whole reason this option exists here.
        enableSessionForAPIKeys: true,
        customAPIKeyGetter: (ctx) => readBearer(ctx.headers ?? undefined),
      }),
    ],
  });

type AuthInstance = ReturnType<typeof createInstance>;

/**
 * Create the identity service for one explicit database and data directory.
 *
 * Construction is cheap; `ready()` does the secret work that can fail.
 */
export const createAuthService = ({
  db,
  dataDir,
  env = process.env,
}: AuthServiceOptions): AuthService => {
  let instance: AuthInstance | undefined;
  let secret: string | undefined;
  let readyPromise: Promise<void> | undefined;

  const hasAccessTokens = async (): Promise<boolean> => {
    const rows = await db
      .select({ id: auth_api_key_table.id })
      .from(auth_api_key_table)
      .where(
        and(eq(auth_api_key_table.referenceId, OPERATOR_ID), accessTokenOnly)
      )
      .limit(1);

    return rows[0] !== undefined;
  };

  const ensureOperator = async (): Promise<string> => {
    const existing = await db
      .select({ id: auth_user_table.id })
      .from(auth_user_table)
      .where(eq(auth_user_table.id, OPERATOR_ID))
      .limit(1);

    if (existing[0] !== undefined) {
      return OPERATOR_ID;
    }

    const now = new Date();

    await db
      .insert(auth_user_table)
      .values({
        createdAt: now,
        email: OPERATOR_EMAIL,
        emailVerified: true,
        id: OPERATOR_ID,
        name: OPERATOR_NAME,
        updatedAt: now,
      })
      .onConflictDoNothing();

    return OPERATOR_ID;
  };

  const ready = async (): Promise<void> => {
    readyPromise ??= Promise.resolve().then(() => {
      secret = resolveSecret({ dataDir, env });
    });

    await readyPromise;
  };

  const authOf = async (): Promise<AuthInstance> => {
    await ready();
    instance ??= createInstance(db, secret ?? "");

    return instance;
  };

  const mintAccessToken = async (name: string): Promise<MintedAccessToken> => {
    const auth = await authOf();
    const userId = await ensureOperator();
    const created = await auth.api.createApiKey({
      body: { name: normaliseName(name, "device"), userId },
    });

    return { id: created.id, token: created.key };
  };

  const mintSignInTicket = async (name: string): Promise<MintedAccessToken> => {
    const auth = await authOf();
    const userId = await ensureOperator();
    const created = await auth.api.createApiKey({
      body: {
        // The expiry is what makes it a ticket, and one request is all it buys.
        expiresIn: SIGN_IN_TICKET_TTL_SECONDS,
        name: normaliseName(name, "sign-in ticket"),
        remaining: 1,
        userId,
      },
    });

    return { id: created.id, token: created.key };
  };

  const redeemSignInTicket = async ({
    name,
    tokenId,
  }: {
    readonly name?: string;
    readonly tokenId: string;
  }): Promise<MintedAccessToken | undefined> => {
    // Only a credential with an expiry is a ticket. A device token cannot mint
    // another one here; that is a deliberate act, not a side effect of asking.
    const rows = await db
      .select({ id: auth_api_key_table.id })
      .from(auth_api_key_table)
      .where(and(eq(auth_api_key_table.id, tokenId), signInTicketOnly))
      .limit(1);

    if (rows[0] === undefined) {
      return undefined;
    }

    return await mintAccessToken(name ?? "");
  };

  return {
    ready,
    ensureOperator,
    hasAccessTokens,
    mintAccessToken,
    mintSignInTicket,
    redeemSignInTicket,

    async resolve(headers) {
      const auth = await authOf();

      try {
        const session = await auth.api.getSession({ headers });

        return session === null
          ? undefined
          : {
              kind: "access-token",
              tokenId: session.session.id,
              userId: session.session.userId,
            };
      } catch (error) {
        // A token that does not resolve is a failed credential, not a server
        // error. The plugin throws; the middleware answers 401.
        if (error instanceof APIError) {
          return;
        }

        throw error;
      }
    },

    async listAccessTokens() {
      const rows = await db
        .select({
          createdAt: auth_api_key_table.createdAt,
          id: auth_api_key_table.id,
          lastRequest: auth_api_key_table.lastRequest,
          name: auth_api_key_table.name,
          start: auth_api_key_table.start,
        })
        .from(auth_api_key_table)
        .where(
          and(eq(auth_api_key_table.referenceId, OPERATOR_ID), accessTokenOnly)
        )
        .orderBy(auth_api_key_table.createdAt);

      return rows;
    },

    async revokeAccessToken(id) {
      await db.delete(auth_api_key_table).where(eq(auth_api_key_table.id, id));
    },
  };
};
