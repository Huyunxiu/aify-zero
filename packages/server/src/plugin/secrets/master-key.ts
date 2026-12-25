import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { ApiError } from "../../errors";

/** Environment variable that supplies an explicit 32-byte Managed Secret master key. */
export const SECRET_MASTER_KEY_ENV = "AIFY_SECRET_MASTER_KEY";

/** Default file under `dataDir` storing the generated 32-byte master key (`0600`). */
export const SECRET_MASTER_KEY_FILENAME = "secret-master.key";

const MASTER_KEY_BYTES = 32;
const HEX_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Seam for resolving the 32-byte AES-256-GCM master key that protects Managed Secrets.
 *
 * Phase 1 ships a host env/file provider; Phase 2 may swap in an OS Keychain or
 * Electron `safeStorage` adapter without changing `SecretManager`.
 */
export interface MasterKeyProvider {
  getMasterKey(): Promise<Buffer>;
}

/** Decode a 32-byte master key from 64-character hex or standard base64 text. */
function decodeMasterKey(raw: string, sourceLabel: string): Buffer {
  const trimmed = raw.trim();
  if (HEX_KEY_PATTERN.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  if (BASE64_PATTERN.test(trimmed)) {
    const decoded = Buffer.from(trimmed, "base64");
    if (decoded.byteLength === MASTER_KEY_BYTES) {
      return decoded;
    }
  }
  throw new ApiError("PLUGIN_SECRET_MASTER_KEY_INVALID", {
    data: {
      reason: `${sourceLabel} must encode exactly ${MASTER_KEY_BYTES} bytes as 64-char hex or base64.`,
    },
  });
}

export interface CreateHostMasterKeyProviderOptions {
  readonly dataDir: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Create the Phase 1 host `MasterKeyProvider`.
 *
 * Reads `AIFY_SECRET_MASTER_KEY` when set (failing closed if malformed), or
 * lazily creates and persists a `0600` key file at `<dataDir>/secret-master.key`.
 */
export function createHostMasterKeyProvider(
  options: CreateHostMasterKeyProviderOptions
): MasterKeyProvider {
  const env = options.env ?? process.env;
  const keyPath = path.join(options.dataDir, SECRET_MASTER_KEY_FILENAME);
  let cachedKey: Buffer | undefined;

  return {
    getMasterKey(): Promise<Buffer> {
      try {
        if (cachedKey !== undefined) {
          return Promise.resolve(cachedKey);
        }

        const envValue = env[SECRET_MASTER_KEY_ENV];
        if (envValue !== undefined && envValue.trim() !== "") {
          cachedKey = decodeMasterKey(envValue, SECRET_MASTER_KEY_ENV);
          return Promise.resolve(cachedKey);
        }

        mkdirSync(options.dataDir, { recursive: true });
        if (!existsSync(keyPath)) {
          const fresh = randomBytes(MASTER_KEY_BYTES);
          try {
            writeFileSync(keyPath, `${fresh.toString("hex")}\n`, {
              encoding: "utf-8",
              flag: "wx",
              mode: 0o600,
            });
          } catch (error) {
            const { code } = error as NodeJS.ErrnoException;
            if (code !== "EEXIST") {
              throw error;
            }
          }
        }

        if (process.platform !== "win32") {
          chmodSync(keyPath, 0o600);
        }

        const diskValue = readFileSync(keyPath, "utf-8");
        cachedKey = decodeMasterKey(diskValue, keyPath);
        return Promise.resolve(cachedKey);
      } catch (error) {
        return Promise.reject(
          error instanceof Error ? error : new Error(String(error))
        );
      }
    },
  };
}
