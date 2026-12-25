import { z } from "zod";
import { blogSchema } from "./blog";
import { nowPageSchema, projectSchema, timelineItemSchema } from "./project";

export const siteProjectSchema = projectSchema.pick({
  _id: true,
  title: true,
  subtitle: true,
  images: true,
  links: true,
  markdown: true,
  tags: true,
  topicGroups: true,
  isFeatured: true,
  updatedAt: true,
});
export type SiteProject = z.infer<typeof siteProjectSchema>;

export const siteTimelineItemSchema = timelineItemSchema.pick({
  _id: true,
  title: true,
  subtitle: true,
  dateFrom: true,
  dateTo: true,
  category: true,
  links: true,
});
export type SiteTimelineItem = z.infer<typeof siteTimelineItemSchema>;

export const sitePostSchema = blogSchema.pick({
  _id: true,
  slug: true,
  title: true,
  excerpt: true,
  content: true,
  timeToRead: true,
  tags: true,
  references: true,
  createdAt: true,
  updatedAt: true,
});
export type SitePost = z.infer<typeof sitePostSchema>;

/**
 * `GET /api/public/site`: everything the public site renders, already filtered
 * to what is published. The site holds no database credential, so nothing
 * unpublished may ever appear here.
 */
export const siteContentSchema = z.object({
  cvUrl: z.string().nullable(),
  projects: z.array(siteProjectSchema),
  timeline: z.array(siteTimelineItemSchema),
  posts: z.array(sitePostSchema),
  now: nowPageSchema.pick({ content: true, updatedAt: true }).nullable(),
});
export type SiteContent = z.infer<typeof siteContentSchema>;

/** Sent by the public site's proxy so per-visitor limits survive the extra hop. */
export const SITE_CLIENT_IP_HEADER = "x-site-client-ip";
export const SITE_SECRET_HEADER = "x-revalidate-secret";
