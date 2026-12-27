import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

/** One root secret, stretched into a separate key for each use. */
function keyFor(purpose: string): Buffer {
  const root = process.env.LATEX_SECRET ?? "";
  if (root.length < 32)
    throw new Error("LATEX_SECRET must be at least 32 characters");
  return Buffer.from(hkdfSync("sha256", root, "", `latex:${purpose}`, 32));
}

export function sign(purpose: string, payload: string): string {
  const body = Buffer.from(payload).toString("base64url");
  const mac = createHmac("sha256", keyFor(purpose)).update(body).digest();
  return `${body}.${mac.toString("base64url")}`;
}

export function verify(purpose: string, token: string): string | null {
  const [body, mac, rest] = token.split(".");
  if (body === undefined || !mac || rest !== undefined) return null;
  const expected = createHmac("sha256", keyFor(purpose)).update(body).digest();
  const given = Buffer.from(mac, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return null;
  return Buffer.from(body, "base64url").toString("utf8");
}

/**
 * AES-256-GCM. `context` is authenticated with the text, so a sealed value
 * copied onto another person's row does not open.
 */
export function seal(plain: string, context: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor("seal"), nonce);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString(
    "base64url",
  );
}

export function unseal(sealed: string, context: string): string | null {
  const raw = Buffer.from(sealed, "base64url");
  if (raw.length < 28) return null;
  const decipher = createDecipheriv(
    "aes-256-gcm",
    keyFor("seal"),
    raw.subarray(0, 12),
  );
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(raw.subarray(12, 28));
  try {
    return Buffer.concat([
      decipher.update(raw.subarray(28)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}
