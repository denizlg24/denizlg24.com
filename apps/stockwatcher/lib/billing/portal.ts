import "server-only";
import { storedCustomerId } from "./customers";
import type { PortalStripe } from "./portal-core";
import { stripe } from "./stripe";

export const portalStripe = (): PortalStripe => stripe() as PortalStripe;

/** The signed-in user's own Stripe customer; null until their first checkout. */
export const customerFor = (userId: string) => storedCustomerId(userId);
