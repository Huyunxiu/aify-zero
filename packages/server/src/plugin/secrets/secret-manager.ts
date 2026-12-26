import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { plugin_managed_secret_table } from "@workspace/db";
import type { Database, PluginManagedSecretModel } from "@workspace/db";
import {
  isForbiddenHostEnvVar,
  MANAGED_SECRET_ENV_NAME_PATTERN,
  normalizeScopeRef,
} from "@workspace/shared/plugin";
import type {
  CapabilityScope,
  ManagedSecretStatus,
} from "@workspace/shared/plugin";
import { and, eq } from "drizzle-orm";

import { ApiError } from "../../errors";
import type { MasterKeyProvider } from "./master-key";
import { redactSecrets } from "./redactor";

const GCM_ALGORITHM = "aes-256-gcm";
const GCM_IV_BYTES = 12;
const GCM_AUTH_TAG_BYTES = 16;

export interface SecretAddress {
  readonly scope: CapabilityScope;
  readonly scopeId: string;
  readonly canonicalId: string;
  readonly key: string;
}

export interface SetEncryptedSecretInput extends SecretAddress {
  readonly value: string;
}

export interface BindEnvSecretInput extends SecretAddress {
  readonly envVarName: string;
}

export interface CreateSecretManagerOptions {
  readonly db: Database;
  readonly masterKeyProvider: MasterKeyProvider;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Build unambiguous length-prefixed GCM AAD binding ciphertext strictly to
 * `(scope, scopeId, canonicalId, key)`.
 */
function buildSecretAad(address: SecretAddress): Buffer {
  const normalized = normalizeScopeRef(address.scope, address.scopeId);
  const parts = [
    normalized.scope,
    normalized.scopeId,
    address.canonicalId,
    address.key,
  ];
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const bytes = Buffer.from(part, "utf-8");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(bytes.byteLength, 0);
    chunks.push(len, bytes);
  }
  return Buffer.concat(chunks);
}

function toBuffer(
  value: Buffer | Uint8Array | null | undefined
): Buffer | null {
  if (value === null || value === undefined) {
    return null;
  }
  return Buffer.isBuffer(value) ? value : Buffer.from(value);
}

/**
 * Host owner of `Managed Secret` storage, AES-256-GCM encryption/decryption,
 * and allowlisted local environment variable bindings (ADR 0089).
 */
export function createSecretManager(options: CreateSecretManagerOptions) {
  const { db, masterKeyProvider } = options;
  const env = options.env ?? process.env;
  /** In-memory set of recently stored/resolved secret values so sync log redactors stay current. */
  const knownActiveSecrets = new Set<string>();
  const trackSecret = (value: string | undefined): void => {
    if (value !== undefined && value.length >= 8) {
      knownActiveSecrets.add(value);
    }
  };

  const findRow = async (
    address: SecretAddress
  ): Promise<PluginManagedSecretModel | undefined> => {
    const normalized = normalizeScopeRef(address.scope, address.scopeId);
    const [row] = await db
      .select()
      .from(plugin_managed_secret_table)
      .where(
        and(
          eq(plugin_managed_secret_table.scope, normalized.scope),
          eq(plugin_managed_secret_table.scopeId, normalized.scopeId),
          eq(plugin_managed_secret_table.canonicalId, address.canonicalId),
          eq(plugin_managed_secret_table.key, address.key)
        )
      )
      .limit(1);
    return row;
  };

  const toMaskedStatus = (
    row: PluginManagedSecretModel | undefined
  ): ManagedSecretStatus => {
    if (!row) {
      return { configured: false, mode: "unset" };
    }
    if (row.mode === "encrypted") {
      return { configured: true, mode: "encrypted" };
    }
    const envVarName = row.envVarName ?? undefined;
    const rawValue = envVarName === undefined ? undefined : env[envVarName];
    return {
      configured: typeof rawValue === "string" && rawValue.length > 0,
      mode: "env",
      ...(envVarName === undefined ? {} : { envVarName }),
    };
  };

  const decryptRow = async (
    row: PluginManagedSecretModel
  ): Promise<string | undefined> => {
    if (row.mode === "env") {
      const { envVarName } = row;
      if (!envVarName || isForbiddenHostEnvVar(envVarName)) {
        return undefined;
      }
      const val = env[envVarName];
      return typeof val === "string" && val.length > 0 ? val : undefined;
    }

    const ciphertext = toBuffer(row.ciphertextBlob);
    const iv = toBuffer(row.ivBlob);
    const authTag = toBuffer(row.authTagBlob);
    if (
      !ciphertext ||
      !iv ||
      !authTag ||
      iv.byteLength !== GCM_IV_BYTES ||
      authTag.byteLength !== GCM_AUTH_TAG_BYTES
    ) {
      throw new ApiError("PLUGIN_SECRET_INVALID", {
        data: {
          canonicalId: row.canonicalId,
          key: row.key,
          reason: "Stored Managed Secret ciphertext is corrupted.",
        },
      });
    }

    const masterKey = await masterKeyProvider.getMasterKey();
    const aad = buildSecretAad({
      scope: row.scope,
      scopeId: row.scopeId,
      canonicalId: row.canonicalId,
      key: row.key,
    });
    const decipher = createDecipheriv(GCM_ALGORITHM, masterKey, iv, {
      authTagLength: GCM_AUTH_TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    const text = plaintext.toString("utf-8");
    trackSecret(text);
    return text;
  };

  return {
    async setEncryptedSecret(
      input: SetEncryptedSecretInput
    ): Promise<ManagedSecretStatus> {
      if (typeof input.value !== "string" || input.value.length === 0) {
        throw new ApiError("PLUGIN_SECRET_INVALID", {
          data: {
            canonicalId: input.canonicalId,
            key: input.key,
            reason: "Managed Secret value must be a non-empty string.",
          },
        });
      }
      if (input.value.includes("\0")) {
        throw new ApiError("PLUGIN_SECRET_INVALID", {
          data: {
            canonicalId: input.canonicalId,
            key: input.key,
            reason: "Managed Secret value must not contain null bytes.",
          },
        });
      }

      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      const masterKey = await masterKeyProvider.getMasterKey();
      const iv = randomBytes(GCM_IV_BYTES);
      const aad = buildSecretAad({
        scope: normalized.scope,
        scopeId: normalized.scopeId,
        canonicalId: input.canonicalId,
        key: input.key,
      });

      const cipher = createCipheriv(GCM_ALGORITHM, masterKey, iv, {
        authTagLength: GCM_AUTH_TAG_BYTES,
      });
      cipher.setAAD(aad);
      const ciphertext = Buffer.concat([
        cipher.update(Buffer.from(input.value, "utf-8")),
        cipher.final(),
      ]);
      const authTag = cipher.getAuthTag();
      const now = new Date();

      await db
        .insert(plugin_managed_secret_table)
        .values({
          scope: normalized.scope,
          scopeId: normalized.scopeId,
          canonicalId: input.canonicalId,
          key: input.key,
          mode: "encrypted",
          ciphertextBlob: ciphertext,
          ivBlob: iv,
          authTagBlob: authTag,
          envVarName: null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            plugin_managed_secret_table.scope,
            plugin_managed_secret_table.scopeId,
            plugin_managed_secret_table.canonicalId,
            plugin_managed_secret_table.key,
          ],
          set: {
            mode: "encrypted",
            ciphertextBlob: ciphertext,
            ivBlob: iv,
            authTagBlob: authTag,
            envVarName: null,
            updatedAt: now,
          },
        });

      trackSecret(input.value);
      return { configured: true, mode: "encrypted" };
    },

    async bindEnvSecret(
      input: BindEnvSecretInput
    ): Promise<ManagedSecretStatus> {
      const envVarName = input.envVarName.trim();
      if (!MANAGED_SECRET_ENV_NAME_PATTERN.test(envVarName)) {
        throw new ApiError("PLUGIN_SECRET_INVALID", {
          data: {
            canonicalId: input.canonicalId,
            key: input.key,
            reason: `Environment variable name "${envVarName}" must match UPPER_SNAKE_CASE.`,
          },
        });
      }
      if (isForbiddenHostEnvVar(envVarName)) {
        throw new ApiError("PLUGIN_SECRET_INVALID", {
          data: {
            canonicalId: input.canonicalId,
            key: input.key,
            reason: `Environment variable "${envVarName}" is reserved for host internals and cannot be bound as a Managed Secret.`,
          },
        });
      }

      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      const now = new Date();
      await db
        .insert(plugin_managed_secret_table)
        .values({
          scope: normalized.scope,
          scopeId: normalized.scopeId,
          canonicalId: input.canonicalId,
          key: input.key,
          mode: "env",
          ciphertextBlob: null,
          ivBlob: null,
          authTagBlob: null,
          envVarName,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            plugin_managed_secret_table.scope,
            plugin_managed_secret_table.scopeId,
            plugin_managed_secret_table.canonicalId,
            plugin_managed_secret_table.key,
          ],
          set: {
            mode: "env",
            ciphertextBlob: null,
            ivBlob: null,
            authTagBlob: null,
            envVarName,
            updatedAt: now,
          },
        });

      const rawValue = env[envVarName];
      trackSecret(rawValue);
      return {
        configured: typeof rawValue === "string" && rawValue.length > 0,
        mode: "env",
        envVarName,
      };
    },

    async deleteSecret(address: SecretAddress): Promise<boolean> {
      const normalized = normalizeScopeRef(address.scope, address.scopeId);
      const deleted = await db
        .delete(plugin_managed_secret_table)
        .where(
          and(
            eq(plugin_managed_secret_table.scope, normalized.scope),
            eq(plugin_managed_secret_table.scopeId, normalized.scopeId),
            eq(plugin_managed_secret_table.canonicalId, address.canonicalId),
            eq(plugin_managed_secret_table.key, address.key)
          )
        )
        .returning({ key: plugin_managed_secret_table.key });
      return deleted.length > 0;
    },

    async deleteByScope(input: {
      readonly scope: CapabilityScope;
      readonly scopeId: string;
    }): Promise<number> {
      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      const deleted = await db
        .delete(plugin_managed_secret_table)
        .where(
          and(
            eq(plugin_managed_secret_table.scope, normalized.scope),
            eq(plugin_managed_secret_table.scopeId, normalized.scopeId)
          )
        )
        .returning({ key: plugin_managed_secret_table.key });
      return deleted.length;
    },

    async deleteByCanonicalId(canonicalId: string): Promise<number> {
      const deleted = await db
        .delete(plugin_managed_secret_table)
        .where(eq(plugin_managed_secret_table.canonicalId, canonicalId))
        .returning({ key: plugin_managed_secret_table.key });
      return deleted.length;
    },

    async listKeysByCanonicalId(canonicalId: string): Promise<string[]> {
      const rows = await db
        .select({ key: plugin_managed_secret_table.key })
        .from(plugin_managed_secret_table)
        .where(eq(plugin_managed_secret_table.canonicalId, canonicalId));
      return [...new Set(rows.map((row) => row.key))].toSorted();
    },

    async getSecretStatus(
      address: SecretAddress
    ): Promise<ManagedSecretStatus> {
      return toMaskedStatus(await findRow(address));
    },

    async listSecretStatuses(input: {
      readonly scope: CapabilityScope;
      readonly scopeId: string;
      readonly canonicalId: string;
    }): Promise<Map<string, ManagedSecretStatus>> {
      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      const rows = await db
        .select()
        .from(plugin_managed_secret_table)
        .where(
          and(
            eq(plugin_managed_secret_table.scope, normalized.scope),
            eq(plugin_managed_secret_table.scopeId, normalized.scopeId),
            eq(plugin_managed_secret_table.canonicalId, input.canonicalId)
          )
        );
      const map = new Map<string, ManagedSecretStatus>();
      for (const row of rows) {
        map.set(row.key, toMaskedStatus(row));
      }
      return map;
    },

    /** Host-internal secret resolution; plaintext must never be returned by API endpoints. */
    async resolveSecretValue(
      address: SecretAddress
    ): Promise<string | undefined> {
      const row = await findRow(address);
      if (!row) {
        return undefined;
      }
      const val = await decryptRow(row);
      trackSecret(val);
      return val;
    },

    /** Synchronously redact any active Managed Secret seen by this runtime from logs or stderr. */
    redactKnownSecrets(text: string): string {
      if (knownActiveSecrets.size === 0) {
        return text;
      }
      return redactSecrets(text, [...knownActiveSecrets]);
    },

    /** Host-internal bulk resolution for one `(scope, scopeId, canonicalId)`. */
    async resolveAllForScope(input: {
      readonly scope: CapabilityScope;
      readonly scopeId: string;
      readonly canonicalId: string;
    }): Promise<
      Map<
        string,
        { readonly status: ManagedSecretStatus; readonly value?: string }
      >
    > {
      const normalized = normalizeScopeRef(input.scope, input.scopeId);
      const rows = await db
        .select()
        .from(plugin_managed_secret_table)
        .where(
          and(
            eq(plugin_managed_secret_table.scope, normalized.scope),
            eq(plugin_managed_secret_table.scopeId, normalized.scopeId),
            eq(plugin_managed_secret_table.canonicalId, input.canonicalId)
          )
        );
      const result = new Map<
        string,
        { readonly status: ManagedSecretStatus; readonly value?: string }
      >();
      for (const row of rows) {
        const status = toMaskedStatus(row);
        const value = await decryptRow(row);
        result.set(row.key, {
          status,
          ...(value === undefined ? {} : { value }),
        });
      }
      return result;
    },
  };
}

export type SecretManager = ReturnType<typeof createSecretManager>;
