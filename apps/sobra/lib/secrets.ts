import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import { secret } from "./config";

const key = (purpose: string) =>
  Buffer.from(hkdfSync("sha256", secret(), "sobra", purpose, 32));

/** AES-256-GCM as `iv.tag.ciphertext`. */
export function seal(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key("seal"), iv);
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), body]
    .map((part) => part.toString("base64url"))
    .join(".");
}

export function open(sealed: string): string {
  const [iv, tag, body] = sealed
    .split(".")
    .map((part) => Buffer.from(part, "base64url"));
  if (!iv || !tag || !body) throw new Error("malformed_secret");
  const decipher = createDecipheriv("aes-256-gcm", key("seal"), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString(
    "utf8",
  );
}

export function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

const mac = (value: string) =>
  createHmac("sha256", key("practice")).update(value).digest("base64url");

export function sign(value: string): string {
  return `${Buffer.from(value).toString("base64url")}.${mac(value)}`;
}

export function verify(token: string): string | null {
  const [body = "", signature = ""] = token.split(".");
  const value = Buffer.from(body, "base64url").toString("utf8");
  const expected = Buffer.from(mac(value));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual)
    ? value
    : null;
}
