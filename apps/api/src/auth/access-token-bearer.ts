import {
  AuthenticationError,
  type Database,
  type SessionAuthResult,
  toSafeUser,
  users,
} from "@repo/cloud-core";
import {
  looksLikeAccessToken,
  resolveAccessToken,
  touchAccessToken,
} from "@repo/cloud-core/platform";
import type { AccessTokenScope } from "@repo/schemas/platform";
import { eq } from "drizzle-orm";
import { GITHUB_SESSION_PREFIX } from "../platform/github-actions/principal";
import { isActiveSuperuser } from "./better-auth";

export const ACCESS_TOKEN_SESSION_PREFIX = "pat:";

const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

export interface AccessTokenSession extends SessionAuthResult {
  scope: AccessTokenScope;
}

/** A session minted from a token, which is not a person at a browser. */
export function isTokenSessionId(sessionId: string | undefined): boolean {
  return (
    sessionId !== undefined &&
    (sessionId.startsWith("oauth:") ||
      sessionId.startsWith(GITHUB_SESSION_PREFIX) ||
      sessionId.startsWith(ACCESS_TOKEN_SESSION_PREFIX))
  );
}

export function accessTokenFromHeaders(headers: Headers): string | null {
  const authorization = headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return null;
  const token = authorization.slice("Bearer ".length).trim();
  return looksLikeAccessToken(token) ? token : null;
}

export function methodAllowedForScope(
  scope: AccessTokenScope,
  method: string,
): boolean {
  return scope === "write" || SAFE_METHODS.has(method.toUpperCase());
}

function invalid(): AuthenticationError {
  return new AuthenticationError(
    "Invalid access token",
    "INVALID_ACCESS_TOKEN",
  );
}

/**
 * Resolves a `dzp_` bearer to the owner it was minted for. Like the `oauth:`
 * path, the owner is re-checked on every request: demoting, banning or
 * un-enrolling them cuts the token off at once rather than at expiry.
 */
export function createAccessTokenResolver(db: Database) {
  return async (secret: string): Promise<AccessTokenSession> => {
    const token = await resolveAccessToken(db, secret);
    if (!token || !(await isActiveSuperuser(db, token.ownerUserId))) {
      throw invalid();
    }
    const owner = await db.query.users.findFirst({
      where: eq(users.id, token.ownerUserId),
    });
    if (!owner) throw invalid();
    await touchAccessToken(db, token.id).catch((error) => {
      console.error("[platform] access token last-used write failed", error);
    });
    return {
      sessionId: `${ACCESS_TOKEN_SESSION_PREFIX}${token.id}`,
      scope: token.scope,
      user: { ...toSafeUser(owner), status: "active", totpEnabled: true },
    };
  };
}
