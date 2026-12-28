import { type AccessToken, createDenizAuth } from "@denizlg24/auth/next";
import { createVerifier } from "@denizlg24/auth/server";
import { OAUTH_AUDIENCE_MEMBERSHIP_CLAIM } from "@repo/schemas/cloud";

import { authIssuer, ownerSubject, publicUrl, resource } from "@/lib/config";

export function sessionCookieName(): string {
  return publicUrl().startsWith("https:") ? "__Host-deniz-auth" : "deniz-auth";
}

/**
 * Family only. deniz auth lets any account sign in to a tenant without an
 * audience, so its token alone admits nobody: the audience claim is there only
 * once the issuer has checked the assigned one.
 */
export function isFamilyToken(token: AccessToken): boolean {
  const tenant = process.env.SOBRA_TENANT_ID;
  const audience = token.claims[OAUTH_AUDIENCE_MEMBERSHIP_CLAIM];
  return (
    !token.machine &&
    Boolean(tenant) &&
    token.tenant === tenant &&
    (token.userId === ownerSubject() ||
      (typeof audience === "string" && audience !== ""))
  );
}

export const auth = createDenizAuth(() => ({
  issuer: authIssuer(),
  clientId: process.env.DENIZ_AUTH_CLIENT_ID ?? "",
  clientSecret: process.env.DENIZ_AUTH_CLIENT_SECRET ?? "",
  secret: process.env.DENIZ_AUTH_SECRET ?? "",
  baseUrl: publicUrl(),
  resource: resource(),
  cookieName: sessionCookieName(),
  afterSignOutPath: "/sign-in",
  errorPath: "/sign-in",
  authorize: isFamilyToken,
}));

let verifier: ReturnType<typeof createVerifier> | null = null;

export function bearerVerifier() {
  verifier ??= createVerifier({ issuer: authIssuer(), audience: resource() });
  return verifier;
}
