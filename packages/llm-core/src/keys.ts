import { createHash, randomBytes } from "node:crypto";

const PREFIX = "llms_";
const PATTERN = /^llms_[A-Za-z0-9_-]{43}$/;

export interface GeneratedKey {
  /** Shown once, never stored. */
  secret: string;
  hash: string;
  /** Enough to recognise the key in a list. */
  prefix: string;
}

export function hashKey(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export function generateKey(): GeneratedKey {
  const secret = `${PREFIX}${randomBytes(32).toString("base64url")}`;
  return {
    secret,
    hash: hashKey(secret),
    prefix: secret.slice(0, PREFIX.length + 6),
  };
}

export function looksLikeKey(value: string): boolean {
  return PATTERN.test(value);
}
