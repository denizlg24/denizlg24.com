import "server-only";
import { cacheDelete, remember } from "../redis";
import { storedCustomerId } from "./customers";
import { type PortalStripe, portalSummary } from "./portal-core";
import { stripe } from "./stripe";
import { portalSummarySchema } from "./stripe-core";

export const portalStripe = (): PortalStripe => stripe() as PortalStripe;

const summaryKey = (customerId: string) => `stripe-portal:v2:${customerId}`;

/**
 * Cards and billing details, kept a minute and dropped on every change made
 * here and on `customer.updated` / `payment_method.*` webhooks.
 */
export const cachedSummary = (customerId: string) =>
  remember({
    key: summaryKey(customerId),
    ttlMs: 60_000,
    schema: portalSummarySchema,
    load: () => portalSummary(portalStripe(), customerId),
  });

export async function invalidatePortal(customerId: string) {
  await cacheDelete(summaryKey(customerId));
}

/** The signed-in user's own Stripe customer; null until their first checkout or card. */
export const customerFor = (userId: string) => storedCustomerId(userId);
