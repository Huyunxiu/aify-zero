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
import { eq } from "drizzle-orm";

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

/** The longest Access Token name the settings screen accepts. */
export const ACCESS_TOKEN_NAME_MAX_LENGTH = 60;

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
  /** Mint one Access Token. When the table is empty this is the bootstrap one. */
  mintAccessToken(name: string): Promise<MintedAccessToken>;
  /** List Access Tokens, oldest first. */
  listAccessTokens(): Promise<AccessTokenSummary[]>;
  /** Revoke one Access Token. Revocation applies to the next request. */
  revokeAccessToken(id: string): Promise<void>;
  /** True when any Access Token exists; the caller decides whether to mint. */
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
        // An Access Token never expires. The owner revokes it instead.
        keyExpiration: { defaultExpiresIn: null },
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
      .where(eq(auth_api_key_table.referenceId, OPERATOR_ID))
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

  return {
    ready,
    ensureOperator,
    hasAccessTokens,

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

    async mintAccessToken(name) {
      const auth = await authOf();
      const userId = await ensureOperator();
      const label = name.trim().slice(0, ACCESS_TOKEN_NAME_MAX_LENGTH);
      const created = await auth.api.createApiKey({
        body: { name: label === "" ? "device" : label, userId },
      });

      return { id: created.id, token: created.key };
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
        .where(eq(auth_api_key_table.referenceId, OPERATOR_ID))
        .orderBy(auth_api_key_table.createdAt);

      return rows;
    },

    async revokeAccessToken(id) {
      await db.delete(auth_api_key_table).where(eq(auth_api_key_table.id, id));
    },
  };
};
