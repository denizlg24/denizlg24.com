import {
  AUTH_APP_URL,
  CLOUD_AUTH_ISSUER,
  DEV_AUTH_APP_URL,
  DEV_CLOUD_AUTH_ISSUER,
} from "@repo/schemas/cloud";

const isDev = process.env.NODE_ENV !== "production";
const trimmed = (url: string) => url.replace(/\/$/, "");

export const APP_SCHEME = "com.denizlg24.sobra";

export function publicUrl(): string {
  return trimmed(
    process.env.SOBRA_URL ??
      (isDev ? "http://localhost:3018" : "https://sobra.denizlg24.com"),
  );
}

export function resource(): string {
  return process.env.SOBRA_RESOURCE ?? publicUrl();
}

export function authIssuer(): string {
  return trimmed(
    process.env.DENIZ_AUTH_ISSUER ??
      (isDev ? DEV_CLOUD_AUTH_ISSUER : CLOUD_AUTH_ISSUER),
  );
}

export function authAppUrl(): string {
  return trimmed(
    process.env.AUTH_APP_URL ?? (isDev ? DEV_AUTH_APP_URL : AUTH_APP_URL),
  );
}

export function ownerSubject(): string | null {
  return process.env.SOBRA_OWNER_SUBJECT || null;
}

/** `next dev` only: anyone may sign in by typing a name. */
export function practiceSignIn(): boolean {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.SOBRA_PRACTICE_SIGN_IN === "1"
  );
}

export function secret(): string {
  const value = process.env.SOBRA_SECRET ?? "";
  if (value.length < 32) throw new Error("SOBRA_SECRET is missing or short");
  return value;
}
