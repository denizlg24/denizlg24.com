import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/metadata";

export default function sitemap(): MetadataRoute.Sitemap {
  return ["/", "/products", "/contact", "/privacy", "/terms"].map((path) => ({
    url: new URL(path, SITE_URL).href,
  }));
}
