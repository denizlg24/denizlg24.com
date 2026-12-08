import { z } from "zod";

import {
  groupNameSchema,
  platformDateTimeSchema,
  resourceNameSchema,
} from "./common";

export const SITE_ICON_CONTENT_TYPES = [
  "image/svg+xml",
  "image/png",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/webp",
  "image/gif",
  "image/jpeg",
] as const;
export const siteIconContentTypeSchema = z.enum(SITE_ICON_CONTENT_TYPES);
export type SiteIconContentType = z.infer<typeof siteIconContentTypeSchema>;

export const SITE_ICON_MAX_BYTES = 256 * 1024;

export const siteIconSchema = z.object({
  contentType: siteIconContentTypeSchema,
  bytes: z.number().int().positive(),
  sourceUrl: z.string(),
  hash: z.string(),
  fetchedAt: platformDateTimeSchema,
});
export type SiteIcon = z.infer<typeof siteIconSchema>;

/** One site that has a stored icon; `hash` changes when the icon does, so it busts caches. */
export const siteIconEntrySchema = z.object({
  group: groupNameSchema,
  site: resourceNameSchema,
  hash: z.string(),
});
export type SiteIconEntry = z.infer<typeof siteIconEntrySchema>;

export const iconIndexSchema = z.object({
  sites: z.array(siteIconEntrySchema),
  /** Each group that has an icon, with the site it comes from. */
  groups: z.array(siteIconEntrySchema),
});
export type IconIndex = z.infer<typeof iconIndexSchema>;
