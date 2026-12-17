import {
  authAudience,
  authAudienceInvite,
  authTenant,
  authUser,
} from "@repo/cloud-core/db/schema";
import {
  type AudiencePerson,
  audiencePolicySchema,
  inviteAudienceInputSchema,
} from "@repo/schemas/cloud";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import { issueAudienceInvitation } from "./audience-invitations";
import { type IdentityVariables, requireIdentity } from "./identity";
import type { TenantRouteOptions } from "./tenants";

const updatePolicySchema = audiencePolicySchema.extend({
  version: z.number().int().positive(),
});
const assignmentSchema = z.object({ audienceId: z.string().min(1).nullable() });

export function audienceRoutes(options: TenantRouteOptions) {
  const { db } = options;
  const app = new Hono<{ Variables: IdentityVariables }>();
  app.use("*", requireIdentity(options, { twoFactor: true }));
  app.use("*", async (c, next) => {
    if (!c.get("identity").superuser)
      return c.json(
        {
          error: {
            code: "FORBIDDEN",
            message: "Only the service owner manages shared audiences.",
          },
        },
        403,
      );
    c.header("Cache-Control", "no-store");
    return next();
  });

  app.get("/", async (c) => {
    const [audiences, apps] = await Promise.all([
      db.select().from(authAudience).orderBy(authAudience.name),
      db
        .select({
          slug: authTenant.slug,
          name: authTenant.name,
          audienceId: authTenant.audienceId,
        })
        .from(authTenant)
        .orderBy(authTenant.name),
    ]);
    return c.json({
      data: audiences.map((audience) => ({
        ...audience,
        apps: apps
          .filter((app) => app.audienceId === audience.id)
          .map(({ slug, name }) => ({ slug, name })),
      })),
    });
  });

  // Everyone the owner might invite: listed addresses and existing accounts.
  app.get("/people", async (c) => {
    const [users, audiences] = await Promise.all([
      db
        .select({ email: authUser.email, name: authUser.name })
        .from(authUser)
        .orderBy(authUser.email),
      db
        .select({ name: authAudience.name, emails: authAudience.emails })
        .from(authAudience),
    ]);
    const people = new Map<string, AudiencePerson>();
    for (const user of users)
      people.set(user.email, {
        email: user.email,
        name: user.name,
        account: true,
        audiences: [],
      });
    for (const audience of audiences)
      for (const email of audience.emails) {
        const person = people.get(email) ?? {
          email,
          name: null,
          account: false,
          audiences: [],
        };
        person.audiences.push(audience.name);
        people.set(email, person);
      }
    return c.json({
      data: [...people.values()].sort((a, b) => a.email.localeCompare(b.email)),
    });
  });

  app.post("/", async (c) => {
    const input = audiencePolicySchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      return c.json(
        {
          error: {
            code: "INVALID_INPUT",
            message: "Check the audience name and email addresses.",
          },
        },
        400,
      );
    const [created] = await db
      .insert(authAudience)
      .values({ ...input.data, id: crypto.randomUUID() })
      .onConflictDoNothing()
      .returning();
    if (!created)
      return c.json(
        {
          error: {
            code: "CONFLICT",
            message: "An audience already uses that name.",
          },
        },
        409,
      );
    return c.json({ data: { ...created, apps: [] } }, 201);
  });

  app.patch("/:id", async (c) => {
    const input = updatePolicySchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      return c.json(
        {
          error: {
            code: "INVALID_INPUT",
            message: "Check the audience name and email addresses.",
          },
        },
        400,
      );
    const { version, ...policy } = input.data;
    let updated: { id: string } | undefined;
    try {
      [updated] = await db
        .update(authAudience)
        .set({ ...policy, version: sql`${authAudience.version} + 1` })
        .where(
          and(
            eq(authAudience.id, c.req.param("id")),
            eq(authAudience.version, version),
          ),
        )
        .returning({ id: authAudience.id });
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          (error.cause as { code?: string })?.code === "23505"
        )
      )
        throw error;
      return c.json(
        {
          error: {
            code: "CONFLICT",
            message: "An audience already uses that name.",
          },
        },
        409,
      );
    }
    if (!updated)
      return c.json(
        {
          error: {
            code: "CONFLICT",
            message:
              "This audience changed. Reopen it to edit the latest version.",
          },
        },
        409,
      );
    return c.json({ data: updated });
  });

  // Invitations cascade with their audience: they are bound to it and
  // meaningless without it. An assigned app is refused instead, because
  // dropping it would silently change who that app lets in.
  app.delete("/:id", async (c) => {
    const id = c.req.param("id");
    const result = await db.transaction(async (tx) => {
      const [audience] = await tx
        .select({ id: authAudience.id })
        .from(authAudience)
        .where(eq(authAudience.id, id))
        .for("update");
      if (!audience) return { status: "missing" } as const;
      const apps = await tx
        .select({ name: authTenant.name })
        .from(authTenant)
        .where(eq(authTenant.audienceId, id))
        .orderBy(authTenant.name);
      if (apps.length > 0) {
        return { status: "assigned", names: apps.map((a) => a.name) } as const;
      }
      await tx.delete(authAudience).where(eq(authAudience.id, id));
      return { status: "deleted" } as const;
    });
    if (result.status === "missing")
      return c.json(
        { error: { code: "NOT_FOUND", message: "Audience not found." } },
        404,
      );
    if (result.status === "assigned")
      return c.json(
        {
          error: {
            code: "CONFLICT",
            message: `Still used by ${result.names.join(", ")}. Move those apps to another audience first.`,
          },
        },
        409,
      );
    return c.json({ data: { id, deleted: true } });
  });

  app.put("/apps/:slug", async (c) => {
    const input = assignmentSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      return c.json(
        { error: { code: "INVALID_INPUT", message: "Choose an audience." } },
        400,
      );
    const { audienceId } = input.data;
    const updated = await db.transaction(async (tx) => {
      if (
        audienceId &&
        !(await tx.query.authAudience.findFirst({
          where: eq(authAudience.id, audienceId),
        }))
      )
        return false;
      const [tenant] = await tx
        .select()
        .from(authTenant)
        .where(eq(authTenant.slug, c.req.param("slug")))
        .for("update");
      if (!tenant) return false;
      if (tenant.audienceId === audienceId) return true;
      if (tenant.audienceId) {
        // Invitations are bound to a destination client. Switching this app
        // leaves every other app using the same audience untouched.
        await tx
          .delete(authAudienceInvite)
          .where(eq(authAudienceInvite.tenantId, tenant.id));
      }
      await tx
        .update(authTenant)
        .set({ audienceId, updatedAt: new Date() })
        .where(eq(authTenant.id, tenant.id));
      return true;
    });
    if (!updated)
      return c.json(
        { error: { code: "NOT_FOUND", message: "App or audience not found." } },
        404,
      );
    return c.json({ data: { audienceId } });
  });
  app.post("/apps/:slug/invitations", async (c) => {
    const input = inviteAudienceInputSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      return c.json(
        {
          error: {
            code: "INVALID_INPUT",
            message: "Enter an email address and a valid destination.",
          },
        },
        400,
      );
    const result = await issueAudienceInvitation(
      db,
      c.req.param("slug"),
      input.data,
    );
    if ("error" in result)
      return c.json(
        { error: { code: "INVALID_INVITATION", message: result.error } },
        400,
      );
    return c.json({ data: result }, result.status === "invited" ? 201 : 200);
  });
  app.delete("/apps/:slug/invitations/:id", async (c) => {
    const tenant = await db.query.authTenant.findFirst({
      columns: { id: true },
      where: eq(authTenant.slug, c.req.param("slug")),
    });
    if (tenant)
      await db
        .delete(authAudienceInvite)
        .where(
          and(
            eq(authAudienceInvite.tenantId, tenant.id),
            eq(authAudienceInvite.id, c.req.param("id")),
          ),
        );
    return c.json({ data: { cancelled: true } });
  });
  return app;
}
