import { z } from "zod";

import { sign, verify } from "@/lib/secret";

const TTL_MS = 60_000;
const ticketSchema = z.object({
  project: z.uuid(),
  person: z.string().min(1),
  name: z.string().min(1),
  until: z.number(),
});
export type Ticket = z.infer<typeof ticketSchema>;

/** Proves who is connecting. What they may do is read from the database. */
export function issueTicket(
  ticket: Omit<Ticket, "until">,
  now = Date.now(),
): string {
  return sign("ticket", JSON.stringify({ ...ticket, until: now + TTL_MS }));
}

export function readTicket(token: string, now = Date.now()): Ticket | null {
  const payload = verify("ticket", token);
  if (!payload) return null;
  const parsed = ticketSchema.safeParse(JSON.parse(payload));
  return parsed.success && parsed.data.until > now ? parsed.data : null;
}
