/**
 * Permanent cryptographic Brain Identity (`<dataRoot>/brain-identity.json`).
 *
 * Generates and atomically persists an Ed25519 signing keypair and an X25519
 * key-exchange keypair on first startup, deriving a stable `brainId`
 * (`aify_br_<base64url>`) from the Ed25519 public key.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import {
  chmod,
  link,
  mkdir,
  readFile,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { BRAIN_ID_PREFIX } from "@workspace/shared/brain-access";
import { buildBrainHealthChallengeMessage } from "@workspace/worker";

export interface KeyPairDerEncoded {
  /** Base64url-encoded SPKI DER public key. */
  readonly publicKey: string;
  /** Base64url-encoded PKCS8 DER private key. */
  readonly privateKey: string;
}

/** Persisted cryptographic Brain Identity (stored with mode `0o600`). */
export interface BrainIdentity {
  readonly version: 1;
  readonly brainId: string;
  readonly createdAt: string;
  readonly ed25519: KeyPairDerEncoded;
  readonly x25519: KeyPairDerEncoded;
}

/** Public projection safe to return to clients, Workers, and mDNS TXT records. */
export interface BrainIdentityPublic {
  readonly brainId: string;
  readonly ed25519PublicKey: string;
  readonly x25519PublicKey: string;
  readonly createdAt: string;
}

/** Derive the canonical `brainId` from a base64url SPKI DER Ed25519 public key. */
export function deriveBrainId(ed25519PublicKey: string): string {
  const der = Buffer.from(ed25519PublicKey, "base64url");
  const digest = createHash("sha256").update(der).digest().subarray(0, 18);
  return `${BRAIN_ID_PREFIX}${digest.toString("base64url")}`;
}

function generateKeyPairBase64Url(
  type: "ed25519" | "x25519"
): KeyPairDerEncoded {
  const { publicKey, privateKey } =
    type === "ed25519"
      ? generateKeyPairSync("ed25519")
      : generateKeyPairSync("x25519");
  const pubDer = publicKey.export({ type: "spki", format: "der" });
  const privDer = privateKey.export({ type: "pkcs8", format: "der" });
  return {
    publicKey: Buffer.from(pubDer).toString("base64url"),
    privateKey: Buffer.from(privDer).toString("base64url"),
  };
}

/** Generate a fresh in-memory cryptographic Brain Identity. */
export function generateBrainIdentity(): BrainIdentity {
  const ed25519 = generateKeyPairBase64Url("ed25519");
  const x25519 = generateKeyPairBase64Url("x25519");
  return {
    version: 1,
    brainId: deriveBrainId(ed25519.publicKey),
    createdAt: new Date().toISOString(),
    ed25519,
    x25519,
  };
}

function isValidKeyPair(
  value: unknown,
  expectedType: "ed25519" | "x25519"
): value is KeyPairDerEncoded {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const pair = value as Partial<KeyPairDerEncoded>;
  if (
    typeof pair.publicKey !== "string" ||
    pair.publicKey.length === 0 ||
    typeof pair.privateKey !== "string" ||
    pair.privateKey.length === 0
  ) {
    return false;
  }
  try {
    const pub = createPublicKey({
      key: Buffer.from(pair.publicKey, "base64url"),
      format: "der",
      type: "spki",
    });
    const priv = createPrivateKey({
      key: Buffer.from(pair.privateKey, "base64url"),
      format: "der",
      type: "pkcs8",
    });
    return (
      pub.asymmetricKeyType === expectedType &&
      priv.asymmetricKeyType === expectedType
    );
  } catch {
    return false;
  }
}

function parsePersistedIdentity(raw: string): BrainIdentity {
  const parsed = JSON.parse(raw) as Partial<BrainIdentity>;
  if (
    parsed.version !== 1 ||
    typeof parsed.brainId !== "string" ||
    !parsed.brainId.startsWith(BRAIN_ID_PREFIX) ||
    typeof parsed.createdAt !== "string" ||
    !isValidKeyPair(parsed.ed25519, "ed25519") ||
    !isValidKeyPair(parsed.x25519, "x25519")
  ) {
    throw new Error("Invalid brain-identity.json format.");
  }

  const expectedId = deriveBrainId(parsed.ed25519.publicKey);
  if (parsed.brainId !== expectedId) {
    throw new Error(
      `Corrupted brain-identity.json: brainId "${parsed.brainId}" does not match Ed25519 public key.`
    );
  }

  return {
    version: 1,
    brainId: parsed.brainId,
    createdAt: parsed.createdAt,
    ed25519: {
      publicKey: parsed.ed25519.publicKey,
      privateKey: parsed.ed25519.privateKey,
    },
    x25519: {
      publicKey: parsed.x25519.publicKey,
      privateKey: parsed.x25519.privateKey,
    },
  };
}

/**
 * Load an existing Brain Identity from disk or atomically create and persist one
 * with owner-only permissions (`0o600`).
 */
export async function loadOrCreateBrainIdentity(
  filePath: string
): Promise<BrainIdentity> {
  try {
    const raw = await readFile(filePath, "utf-8");
    return parsePersistedIdentity(raw);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }

  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });

  const generated = generateBrainIdentity();
  const payload = `${JSON.stringify(generated, null, 2)}\n`;
  const tempPath = `${filePath}.tmp.${String(process.pid)}.${randomBytes(6).toString("hex")}`;

  await writeFile(tempPath, payload, { encoding: "utf-8", mode: 0o600 });
  await chmod(tempPath, 0o600);

  // Link the finished temp file into place. Hard-link creation fails with EEXIST
  // atomically, so concurrent first starts cannot overwrite each other's identity.
  try {
    await link(tempPath, filePath);
    await unlink(tempPath).catch(() => undefined);
    await chmod(filePath, 0o600);
    return generated;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EEXIST") {
      await unlink(tempPath).catch(() => undefined);
      const existingRaw = await readFile(filePath, "utf-8");
      return parsePersistedIdentity(existingRaw);
    }
    if (
      code === "EPERM" ||
      code === "ENOSYS" ||
      code === "ENOTSUP" ||
      code === "EXDEV"
    ) {
      // Some filesystems do not support hard links. Exclusive create still prevents overwrite.
      try {
        await writeFile(filePath, payload, {
          encoding: "utf-8",
          flag: "wx",
          mode: 0o600,
        });
        await unlink(tempPath).catch(() => undefined);
        await chmod(filePath, 0o600);
        return generated;
      } catch (writeError) {
        await unlink(tempPath).catch(() => undefined);
        if ((writeError as NodeJS.ErrnoException).code === "EEXIST") {
          const existingRaw = await readFile(filePath, "utf-8");
          return parsePersistedIdentity(existingRaw);
        }
        throw writeError;
      }
    }
    await unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

/** Sign a Worker health challenge with the permanent Ed25519 Brain key. */
export function signBrainHealthChallenge(
  identity: BrainIdentity,
  challenge: string
): string {
  const privateKey = createPrivateKey({
    key: Buffer.from(identity.ed25519.privateKey, "base64url"),
    format: "der",
    type: "pkcs8",
  });
  const message = buildBrainHealthChallengeMessage(identity.brainId, challenge);
  return sign(null, Buffer.from(message, "utf-8"), privateKey).toString(
    "base64url"
  );
}

/** Extract the public fields of a Brain Identity (never exposes private keys). */
export function toBrainIdentityPublic(
  identity: BrainIdentity
): BrainIdentityPublic {
  return {
    brainId: identity.brainId,
    ed25519PublicKey: identity.ed25519.publicKey,
    x25519PublicKey: identity.x25519.publicKey,
    createdAt: identity.createdAt,
  };
}
