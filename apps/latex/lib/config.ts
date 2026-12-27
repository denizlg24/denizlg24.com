import {
  AUTH_APP_URL,
  CLOUD_AUTH_ISSUER,
  DEV_AUTH_APP_URL,
  DEV_CLOUD_AUTH_ISSUER,
} from "@repo/schemas/cloud";

const isDev = process.env.NODE_ENV !== "production";
const trimmed = (url: string) => url.replace(/\/$/, "");

export function publicUrl(): string {
  return trimmed(
    process.env.LATEX_URL ??
      (isDev ? "http://localhost:3017" : "https://latex.denizlg24.com"),
  );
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

/**
 * Lets anyone sign in under any name, to try collaboration without the auth
 * stack. Only ever on a loopback address, whatever the environment says.
 */
export function practiceSignIn(): boolean {
  return (
    process.env.LATEX_PRACTICE_SIGN_IN === "1" &&
    new URL(publicUrl()).hostname === "localhost"
  );
}
