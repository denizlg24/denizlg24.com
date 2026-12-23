import "server-only";
import { createHash } from "node:crypto";
import { type AccessToken, createDenizAuth } from "@denizlg24/auth/next";
import {
  DEV_OAUTH_RESOURCES,
  OAUTH_RESOURCES,
  OAUTH_SUPERUSER_CLAIM,
} from "@repo/schemas/cloud";
import { headers } from "next/headers";
import { connection } from "next/server";
import { cache } from "react";
import { z } from "zod";
import { publicUrl } from "./env";

export class AccessError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const isDev = process.env.NODE_ENV !== "production";
const cloudApi = () =>
  process.env.LLMS_CLOUD_API_URL ?? "https://api.denizlg24.com";

function isOwnerToken(token: AccessToken): boolean {
  return !token.machine && token.claims[OAUTH_SUPERUSER_CLAIM] === true;
}

export const auth = createDenizAuth(() => ({
  issuer: process.env.LLMS_AUTH_ISSUER || undefined,
  clientId: process.env.DENIZ_AUTH_CLIENT_ID ?? "",
  clientSecret: process.env.DENIZ_AUTH_CLIENT_SECRET ?? "",
  secret: process.env.DENIZ_AUTH_SECRET ?? "",
  baseUrl: publicUrl(),
  resource:
    process.env.LLMS_ADMIN_RESOURCE ??
    (isDev ? DEV_OAUTH_RESOURCES.api : OAUTH_RESOURCES.api),
  cookieName: publicUrl().startsWith("https:")
    ? "__Host-deniz-auth"
    : "deniz-auth",
  afterSignOutPath: "/",
  errorPath: "/",
  authorize: isOwnerToken,
}));

export interface Owner {
  id: string;
  username: string;
}

const meSchema = z.object({
  data: z.object({ id: z.string(), username: z.string(), role: z.string() }),
});

const OWNER_TTL_MS = 20_000;
let confirmed: { token: string; owner: Owner; until: number } | null = null;

/**
 * The live view polls every two seconds and `/api/me` is the check that a
 * demoted or banned owner is out, so one answer is reused for 20 seconds.
 * Only a yes is kept, for the one token it was given for.
 */
async function confirmOwner(accessToken: string): Promise<Owner | null> {
  const token = createHash("sha256").update(accessToken).digest("hex");
  if (confirmed?.token === token && confirmed.until > Date.now())
    return confirmed.owner;
  let response: Response;
  try {
    response = await fetch(new URL("/api/me", cloudApi()), {
      headers: { authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new AccessError(503, "Cloud authentication is unavailable");
  }
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok)
    throw new AccessError(503, "Cloud authentication is unavailable");
  const { data } = meSchema.parse(await response.json());
  if (data.role !== "superuser") return null;
  const owner = { id: data.id, username: data.username };
  confirmed = { token, owner, until: Date.now() + OWNER_TTL_MS };
  return owner;
}

const ownerSession = cache(async (): Promise<Owner | null> => {
  const session = await auth.getSession();
  if (!session || !isOwnerToken(session.token)) return null;
  return confirmOwner(session.accessToken);
});

export async function requireOwner(): Promise<Owner> {
  const owner = await ownerSession();
  if (!owner) throw new AccessError(401, "Signed out");
  return owner;
}

export async function requireSameOrigin(): Promise<void> {
  const origin = (await headers()).get("origin");
  if (!origin || origin !== new URL(publicUrl()).origin)
    throw new AccessError(403, "Invalid request origin");
}

export type Gate =
  | { kind: "ok"; owner: Owner }
  | { kind: "signed-out" }
  | { kind: "unavailable" };

export const gate = cache(async (): Promise<Gate> => {
  await connection();
  try {
    const owner = await ownerSession();
    return owner ? { kind: "ok", owner } : { kind: "signed-out" };
  } catch {
    return { kind: "unavailable" };
  }
});

/** Pages re-check the session themselves: a layout is not re-run on navigation. */
export async function signedIn(): Promise<boolean> {
  return (await gate()).kind === "ok";
}
