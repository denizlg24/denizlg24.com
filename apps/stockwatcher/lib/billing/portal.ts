import "server-only";
import { z } from "zod";
import { cacheDelete, remember } from "../redis";
import { storedCustomerId } from "./customers";
import {
  type PortalStripe,
  type PortalSummary,
  portalSummary,
} from "./portal-core";
import { stripe } from "./stripe";

export const portalStripe = (): PortalStripe => stripe() as PortalStripe;

const summaryKey = (customerId: string) => `stripe-portal:v1:${customerId}`;

const summarySchema: z.ZodType<PortalSummary> = z.object({
  cards: z.array(
    z.object({
      id: z.string(),
      brand: z.string(),
      last4: z.string(),
      expMonth: z.number(),
      expYear: z.number(),
      isDefault: z.boolean(),
    }),
  ),
  details: z.object({
    name: z.string().nullable(),
    email: z.string().nullable(),
    address: z
      .object({
        line1: z.string().nullable(),
        line2: z.string().nullable(),
        city: z.string().nullable(),
        postal_code: z.string().nullable(),
        state: z.string().nullable(),
        country: z.string().nullable(),
      })
      .nullable(),
    taxIds: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        value: z.string(),
        status: z.string().nullable(),
      }),
    ),
  }),
});

/** Cards and billing details, kept a minute and dropped on every change. */
export const cachedSummary = (customerId: string) =>
  remember({
    key: summaryKey(customerId),
    ttlMs: 60_000,
    schema: summarySchema,
    load: () => portalSummary(portalStripe(), customerId),
  });

export async function invalidatePortal(customerId: string) {
  await cacheDelete(summaryKey(customerId));
}

/** The signed-in user's own Stripe customer; null until their first checkout or card. */
export const customerFor = (userId: string) => storedCustomerId(userId);
