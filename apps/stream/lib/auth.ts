import { type AccessToken, createDenizAuth } from "@denizlg24/auth/next";
import { createVerifier } from "@denizlg24/auth/server";
import { OAUTH_AUDIENCE_MEMBERSHIP_CLAIM } from "@repo/schemas/cloud";

import {
  authIssuer,
  ownerSubject,
  streamBaseUrl,
  streamResource,
  streamTenant,
} from "@/lib/config";

export function sessionCookieName(): string {
  return streamBaseUrl().startsWith("https:")
    ? "__Host-deniz-auth"
    : "deniz-auth";
}

/**
 * A verified token for Stream's tenant carries app_audience only after the
 * issuer has checked the assigned policy. Existing installations without a
 * shared policy continue to admit their configured household.
 */
export function isFamilyToken(token: AccessToken): boolean {
  const tenant = streamTenant();
  const allowed = new Set([
    ownerSubject(),
    ...(process.env.STREAM_FAMILY_SUBJECTS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  ]);
  return (
    !token.machine &&
    tenant !== null &&
    token.tenant === tenant &&
    (allowed.has(token.userId) ||
      typeof token.claims[OAUTH_AUDIENCE_MEMBERSHIP_CLAIM] === "string")
  );
}

export const auth = createDenizAuth(() => ({
  issuer: authIssuer(),
  clientId: process.env.DENIZ_AUTH_CLIENT_ID ?? "",
  clientSecret: process.env.DENIZ_AUTH_CLIENT_SECRET ?? "",
  secret: process.env.DENIZ_AUTH_SECRET ?? "",
  baseUrl: streamBaseUrl(),
  resource: streamResource(),
  cookieName: sessionCookieName(),
  afterSignOutPath: "/sign-in",
  errorPath: "/sign-in",
  authorize: isFamilyToken,
}));

let verifier: ReturnType<typeof createVerifier> | null = null;

export function bearerVerifier() {
  verifier ??= createVerifier({
    issuer: authIssuer(),
    audience: streamResource(),
  });
  return verifier;
}
