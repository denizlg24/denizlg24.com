import { type SiteContent, siteContentSchema } from "@repo/schemas/site";
import { cache } from "react";
import { adminOrigin } from "./admin-origin";
import { sampleContent } from "./sample-content";

export const CONTENT_TAG = "content";
const DAY = 86_400;

/**
 * Throws when the admin cannot answer: Next then keeps serving the last page
 * it rendered, and a build fails instead of publishing an empty site.
 */
export const getContent = cache(async (): Promise<SiteContent> => {
  if (process.env.SITE_CONTENT === "sample") return sampleContent;
  const response = await fetch(`${adminOrigin()}/api/public/site`, {
    next: { revalidate: DAY, tags: [CONTENT_TAG] },
  });
  if (!response.ok) {
    throw new Error(`Site content answered ${response.status}`);
  }
  return siteContentSchema.parse(await response.json());
});
