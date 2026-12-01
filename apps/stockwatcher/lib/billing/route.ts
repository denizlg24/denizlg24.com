import "server-only";
import type { z } from "zod";
import { currentUser, json, sameOrigin } from "@/lib/auth";
import type { Identity } from "@/lib/db";
import { allow } from "@/lib/redis";
import { billingEnabled } from "./credits";
import { forgetCustomer, storedCustomerId } from "./customers";
import { CustomerGone, PortalError } from "./portal-core";
import { ensureCustomer, stripeReady } from "./stripe";

type Guarded =
  | { ok: true; user: Identity; customerId: string | null }
  | { ok: false; response: Response };

/**
 * The gate every billing route passes: same origin for writes, a signed-in
 * non-preview user, billing open, and a per-user rate limit. The Stripe
 * customer is always the one stored for this user, never one from the request.
 */
export async function billingGuard(
  request: Request,
  options: { write: boolean; createCustomer?: boolean; limit?: number },
): Promise<Guarded> {
  const fail = (error: string, status: number) => ({
    ok: false as const,
    response: json({ error }, status),
  });
  if (options.write && !sameOrigin(request))
    return fail("Origin not allowed", 403);
  const user = await currentUser();
  if (!user || user.demo) return fail("Sign in to manage billing.", 401);
  if (!billingEnabled() || !stripeReady())
    return fail("Billing is not open yet.", 503);
  const limit = options.limit ?? (options.write ? 20 : 60);
  if (
    !(await allow(
      `billing:${options.write ? "w" : "r"}:${user.id}`,
      limit,
      60_000,
    ))
  )
    return fail("Too many requests. Try again in a minute.", 429);
  try {
    const customerId = options.createCustomer
      ? await ensureCustomer({
          id: user.id,
          name: user.name,
          email: user.emailVerified ? user.email : null,
        })
      : await storedCustomerId(user.id);
    return { ok: true, user, customerId };
  } catch (error) {
    return { ok: false, response: await billingFailure(error, "customer") };
  }
}

export async function readJson<S extends z.ZodType>(
  request: Request,
  schema: S,
): Promise<z.infer<S> | null> {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  return parsed.success ? parsed.data : null;
}

/**
 * Portal errors keep their own message; anything else is logged by name only.
 * A customer deleted in Stripe is forgotten, so the next purchase or card
 * creates a new one.
 */
export async function billingFailure(error: unknown, action: string) {
  if (error instanceof CustomerGone) {
    await forgetCustomer(error.customerId).catch(() => undefined);
    return json({ error: error.message }, error.status);
  }
  if (error instanceof PortalError)
    return json({ error: error.message }, error.status);
  console.warn(`Stripe ${action} failed`, {
    name: error instanceof Error ? error.name : "UnknownError",
  });
  return json({ error: "Billing is unavailable right now. Try again." }, 502);
}

export const noCustomer = () =>
  json({ error: "There is no billing profile on this account yet." }, 404);
