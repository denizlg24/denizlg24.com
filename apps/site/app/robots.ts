import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/profile";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: ["/", "/api/file/"], disallow: "/api/" },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
