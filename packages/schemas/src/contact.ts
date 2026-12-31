import { z } from "zod";

/** What the sender is interested in. Only the Aznik site asks. */
export const contactTopicSchema = z.enum([
  "investing",
  "collaborating",
  "early-access",
  "press",
  "other",
]);
export type ContactTopic = z.infer<typeof contactTopicSchema>;

/** The site a message came from; absent for the portfolio. */
export const contactSourceSchema = z.enum(["aznik"]);
export type ContactSource = z.infer<typeof contactSourceSchema>;

export const contactSchema = z.object({
  _id: z.string(),
  ticketId: z.string(),
  name: z.string(),
  email: z.string(),
  message: z.string(),
  source: contactSourceSchema.optional(),
  topic: contactTopicSchema.optional(),
  company: z.string().optional(),
  ipAddress: z.string(),
  userAgent: z.string(),
  status: z.enum(["pending", "read", "responded", "archived"]),
  emailSent: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type IContact = z.infer<typeof contactSchema>;

export const contactInputSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters"),
  email: z.string().email("Please enter a valid email address"),
  message: z.string().min(10, "Message must be at least 10 characters"),
  source: contactSourceSchema.optional(),
  topic: contactTopicSchema.optional(),
  company: z.string().trim().max(120).optional(),
});
export type ContactInput = z.infer<typeof contactInputSchema>;

export const contactReplySchema = z.object({
  message: z.string().trim().min(1).max(20_000),
});
export type ContactReply = z.infer<typeof contactReplySchema>;

/** `GET /contacts`. */
export const contactListResponseSchema = z.object({
  contacts: z.array(contactSchema),
  stats: z.object({
    pending: z.number(),
    read: z.number(),
    responded: z.number(),
    archived: z.number(),
    total: z.number(),
  }),
});
export type ContactListResponse = z.infer<typeof contactListResponseSchema>;
