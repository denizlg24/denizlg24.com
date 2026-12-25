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
    process.env.PRINT_URL ??
      (isDev ? "http://localhost:3015" : "https://print.denizlg24.com"),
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

export function ownerSubject(): string | null {
  return process.env.PRINT_OWNER_SUBJECT || null;
}

/** The home network, the only place a printer may be. */
export function printerNetwork(): string {
  return process.env.PRINT_NETWORK || "192.168.1.0/24";
}

/** Stands in for the signed-in account under `next dev` only. */
export function devSubject(): string | null {
  if (process.env.NODE_ENV !== "development") return null;
  return process.env.PRINT_DEV_SUBJECT || null;
}
