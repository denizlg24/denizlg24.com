import { randomBytes } from "node:crypto";
import {
  CREDENTIAL_ACCOUNT_ISSUER,
  type Database,
  hashPassword,
} from "@repo/cloud-core";
import {
  authAccount,
  authAudience,
  authAudienceInvite,
  authOauthClient,
  authTenant,
  authUser,
} from "@repo/cloud-core/db/schema";
import {
  type InvitationInfo,
  type InviteAudienceResult,
  type inviteAudienceInputSchema,
  MIN_PASSWORD_LENGTH,
} from "@repo/schemas/cloud";
import { and, eq, gt, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { isCloudAuthTrustedOrigin } from "./better-auth";
import { clientKind } from "./oauth-clients";
import { registeredReturnUrl } from "./return-link";
import { parseClientMetadata, tenantOfClientMetadata } from "./tenancy";
import type { TenantRouteOptions } from "./tenants";
import { signupTokenHash } from "./users";

// New links carry hex: messengers linkify, italicise or trim around `_` and
// `-`, which silently broke base64url tokens. Old 43-char links still parse.
const tokenInput = z.object({
  token: z.string().regex(/^(?:[0-9a-f]{64}|[A-Za-z0-9_-]{43})$/),
});
const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const acceptInput = tokenInput.extend({
  password: z.string().min(MIN_PASSWORD_LENGTH).max(128),
});
const unavailable = {
  error: {
    code: "INVALID_INVITATION",
    message:
      "This link is no longer valid. It expired, was replaced by a newer link, was cancelled, or was already used. Ask for a new one.",
  },
};
const existing = {
  error: {
    code: "ACCOUNT_EXISTS",
    message:
      "This address already has an account. Sign in to the app with its existing credentials.",
  },
};

async function invitationContext(
  db: Pick<Database, "select">,
  token: string,
  claim = false,
) {
  const query = db
    .select({
      invite: authAudienceInvite,
      tenant: authTenant,
      audience: authAudience,
      client: authOauthClient,
    })
    .from(authAudienceInvite)
    .innerJoin(authTenant, eq(authTenant.id, authAudienceInvite.tenantId))
    .innerJoin(
      authAudience,
      and(
        eq(authAudience.id, authTenant.audienceId),
        eq(authAudience.id, authAudienceInvite.audienceId),
      ),
    )
    .innerJoin(
      authOauthClient,
      eq(authOauthClient.clientId, authAudienceInvite.clientId),
    )
    .where(
      and(
        eq(authAudienceInvite.tokenHash, signupTokenHash(token)),
        gt(authAudienceInvite.expiresAt, new Date()),
      ),
    );
  const [row] = await (claim
    ? query.for("update", { of: authAudienceInvite })
    : query);
  if (!row) return null;
  const { invite, tenant, audience, client } = row;
  if (
    tenant.disabled ||
    tenant.signup === "closed" ||
    client.disabled ||
    clientKind(client) !== "web" ||
    tenantOfClientMetadata(parseClientMetadata(client.metadata)) !==
      tenant.id ||
    (audience.access === "emails" && !audience.emails.includes(invite.email)) ||
    !registeredReturnUrl(invite.destination, client.redirectUris)
  )
    return null;
  const info: InvitationInfo = {
    appName: tenant.name,
    logoUrl: tenant.logoUrl,
    email: invite.email,
    destination: invite.destination,
    mfa: audience.mfa,
  };
  return { id: invite.id, info };
}

/**
 * Only the service owner may hand out a link that vouches for a new identity.
 * Inviting is also how someone joins a listed audience, and an address that
 * already has an account needs only that.
 */
export async function issueAudienceInvitation(
  db: Database,
  slug: string,
  input: z.infer<typeof inviteAudienceInputSchema>,
): Promise<InviteAudienceResult | { error: string }> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ tenant: authTenant, audience: authAudience })
      .from(authTenant)
      .innerJoin(authAudience, eq(authTenant.audienceId, authAudience.id))
      .where(eq(authTenant.slug, slug))
      // Exclusive from the start: two invitations that both append to a
      // shared audience would otherwise each hold a share lock and deadlock
      // upgrading it.
      .for("update");
    if (!row || row.tenant.disabled || row.tenant.signup === "closed")
      return {
        error:
          "Select an audience and enable invite-only or open sign-up for this app.",
      };
    const client = await tx.query.authOauthClient.findFirst({
      where: eq(authOauthClient.clientId, input.clientId),
    });
    const destination = registeredReturnUrl(
      input.destination,
      client?.redirectUris ?? [],
    );
    if (
      !client ||
      client.disabled ||
      clientKind(client) !== "web" ||
      tenantOfClientMetadata(parseClientMetadata(client.metadata)) !==
        row.tenant.id ||
      !destination
    )
      return {
        error: "Choose an active web client and its registered sign-in origin.",
      };
    const { audience } = row;
    const listed =
      audience.access === "open" || audience.emails.includes(input.email);
    if (!listed) {
      if (audience.emails.length >= 2000)
        return { error: `${audience.name} is full (2000 addresses).` };
      await tx
        .update(authAudience)
        .set({
          emails: [...audience.emails, input.email].sort(),
          version: sql`${authAudience.version} + 1`,
        })
        .where(eq(authAudience.id, audience.id));
    }
    const added = listed ? null : audience.name;
    if (
      await tx.query.authUser.findFirst({
        columns: { id: true },
        where: eq(authUser.email, input.email),
      })
    )
      return { status: "account", addedTo: added };
    const token = randomBytes(32).toString("hex");
    const values = {
      id: crypto.randomUUID(),
      audienceId: audience.id,
      tenantId: row.tenant.id,
      clientId: client.clientId,
      email: input.email,
      destination,
      tokenHash: signupTokenHash(token),
      expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
    };
    await tx
      .insert(authAudienceInvite)
      .values(values)
      .onConflictDoUpdate({
        target: [authAudienceInvite.clientId, authAudienceInvite.email],
        set: values,
      });
    return {
      status: "invited",
      token,
      expiresAt: values.expiresAt.toISOString(),
      addedTo: added,
    };
  });
}

export function publicInvitationRoutes(options: TenantRouteOptions) {
  const { db } = options;
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (
      !isCloudAuthTrustedOrigin(
        c.req.header("origin") ?? "",
        options.trustedOrigins,
      )
    )
      return c.json(
        { error: { code: "FORBIDDEN", message: "Untrusted origin." } },
        403,
      );
    return next();
  });
  app.post("/preview", async (c) => {
    const input = tokenInput.safeParse(await c.req.json().catch(() => null));
    const invite = input.success
      ? await invitationContext(db, input.data.token)
      : null;
    return invite ? c.json({ data: invite.info }) : c.json(unavailable, 404);
  });
  app.post("/accept", async (c) => {
    const input = acceptInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success)
      return c.json(
        {
          error: {
            code: "INVALID_INPUT",
            message: "Check the invitation and password.",
          },
        },
        400,
      );
    // Claim the row first. Any failed write rolls back both the account and
    // consumption. A second browser can never overwrite the new credential.
    const result = await db.transaction(async (tx) => {
      const invite = await invitationContext(tx, input.data.token, true);
      if (!invite) return null;
      const { email } = invite.info;
      const id = crypto.randomUUID();
      const [user] = await tx
        .insert(authUser)
        .values({
          id,
          email,
          name: email.split("@")[0] ?? email,
          realm: "public",
          role: "user",
          emailVerified: true,
          status: "active",
        })
        .onConflictDoNothing({ target: authUser.email })
        .returning({ id: authUser.id });
      await tx
        .delete(authAudienceInvite)
        .where(eq(authAudienceInvite.id, invite.id));
      if (!user) return "exists";
      await tx.insert(authAccount).values({
        id: crypto.randomUUID(),
        providerId: "credential",
        issuer: CREDENTIAL_ACCOUNT_ISSUER,
        accountId: id,
        userId: id,
        password: await hashPassword(input.data.password),
      });
      return invite.info;
    });
    if (!result) return c.json(unavailable, 404);
    if (result === "exists") return c.json(existing, 409);
    return c.json({ data: result });
  });
  return app;
}
