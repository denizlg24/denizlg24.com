import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { CloudCoreError } from "../errors";

export const KMS_KEY_BYTES = 32;
export const DEFAULT_KMS_DIRECTORY = "/etc/deniz-kms";

const IV_BYTES = 12;
const TAG_BYTES = 16;
const SEAL_PREFIX = "v1.";
const ROOT_KEY_FILE = /^root-([1-9][0-9]*)\.key$/;
const ROOT_KEY_ID = /^root-([1-9][0-9]*)$/;

/** Never retried and never logged with key material; the message names ids only. */
export class KmsError extends CloudCoreError {
  readonly status = 503;
}

export function rootKeyId(version: number): string {
  return `root-${version}`;
}

export function rootKeyFileName(keyId: string): string {
  if (!ROOT_KEY_ID.test(keyId)) {
    throw new KmsError(`Not a root key id: ${keyId}`, "KMS_KEY_ID_INVALID");
  }
  return `${keyId}.key`;
}

/** Context that a sealed blob only opens under; a mismatch fails authentication. */
export type SealContext = string;

export function newKeyMaterial(): Buffer {
  return randomBytes(KMS_KEY_BYTES);
}

function requireKeyBytes(key: Buffer): void {
  if (key.length !== KMS_KEY_BYTES) {
    throw new KmsError("Key must be 32 bytes", "KMS_KEY_LENGTH");
  }
}

/** AES-256-GCM; the blob is `v1.` + base64(iv | tag | ciphertext). */
export function seal(
  key: Buffer,
  plaintext: Buffer,
  context: SealContext,
): string {
  requireKeyBytes(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return `${SEAL_PREFIX}${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")}`;
}

export function unseal(
  key: Buffer,
  sealed: string,
  context: SealContext,
): Buffer {
  requireKeyBytes(key);
  if (!sealed.startsWith(SEAL_PREFIX)) {
    throw new KmsError("Unknown ciphertext format", "KMS_CIPHERTEXT_FORMAT");
  }
  const raw = Buffer.from(sealed.slice(SEAL_PREFIX.length), "base64");
  if (raw.length < IV_BYTES + TAG_BYTES) {
    throw new KmsError("Ciphertext is truncated", "KMS_CIPHERTEXT_FORMAT");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    raw.subarray(0, IV_BYTES),
  );
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  try {
    return Buffer.concat([
      decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]);
  } catch {
    throw new KmsError(
      "Ciphertext failed authentication: wrong key or wrong context",
      "KMS_DECRYPT_FAILED",
    );
  }
}

export interface RootKeyRing {
  /** The version new wraps use: the highest one loaded. */
  readonly currentKeyId: string;
  readonly keyIds: readonly string[];
  has(keyId: string): boolean;
  wrap(
    plaintext: Buffer,
    context: SealContext,
  ): { keyId: string; sealed: string };
  unwrap(keyId: string, sealed: string, context: SealContext): Buffer;
}

/** The only way to build a ring; the file loader and tests both end up here. */
export function createRootKeyRing(
  keys: ReadonlyMap<string, Buffer>,
): RootKeyRing {
  const versions = [...keys.keys()].map((id) => {
    const match = ROOT_KEY_ID.exec(id);
    if (!match?.[1]) {
      throw new KmsError(`Not a root key id: ${id}`, "KMS_KEY_ID_INVALID");
    }
    return { id, version: Number(match[1]) };
  });
  versions.sort((a, b) => a.version - b.version);
  const newest = versions.at(-1);
  if (!newest) {
    throw new KmsError("No KMS root key is loaded", "KMS_UNAVAILABLE");
  }
  for (const key of keys.values()) requireKeyBytes(key);

  function keyFor(keyId: string): Buffer {
    const key = keys.get(keyId);
    if (!key) {
      throw new KmsError(
        `KMS root key ${keyId} is not available`,
        "KMS_KEY_MISSING",
      );
    }
    return key;
  }

  return {
    currentKeyId: newest.id,
    keyIds: versions.map((entry) => entry.id),
    has: (keyId) => keys.has(keyId),
    wrap: (plaintext, context) => ({
      keyId: newest.id,
      sealed: seal(keyFor(newest.id), plaintext, context),
    }),
    unwrap: (keyId, sealed, context) => unseal(keyFor(keyId), sealed, context),
  };
}

/**
 * Loads every `root-<version>.key` from `directory`. Each must be a regular
 * file of exactly 32 bytes readable by nobody but its owner: a key a group
 * could read is treated as already leaked.
 */
export function loadRootKeyRing(
  directory: string = DEFAULT_KMS_DIRECTORY,
): RootKeyRing {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    throw new KmsError(
      `KMS directory ${directory} is not readable`,
      "KMS_UNAVAILABLE",
    );
  }
  const keys = new Map<string, Buffer>();
  for (const name of names) {
    const match = ROOT_KEY_FILE.exec(name);
    if (!match?.[1]) continue;
    const path = join(directory, name);
    const stat = lstatSync(path);
    if (!stat.isFile()) {
      throw new KmsError(`${path} is not a regular file`, "KMS_KEY_FILE");
    }
    if ((stat.mode & 0o077) !== 0) {
      throw new KmsError(
        `${path} must not be accessible to group or others`,
        "KMS_KEY_PERMISSIONS",
      );
    }
    const key = readFileSync(path);
    if (key.length !== KMS_KEY_BYTES) {
      throw new KmsError(`${path} must hold 32 bytes`, "KMS_KEY_LENGTH");
    }
    keys.set(rootKeyId(Number(match[1])), key);
  }
  return createRootKeyRing(keys);
}

/** Constant-time comparison for hashes and tokens derived from secrets. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}
