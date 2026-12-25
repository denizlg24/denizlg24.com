import type { MetadataRoute } from "next";
import { getContent } from "@/lib/content";
import { SITE_URL } from "@/lib/profile";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { projects, posts } = await getContent();
  return [
    ...["", "/projects", "/blog", "/now", "/contact"].map((path) => ({
      url: `${SITE_URL}${path}`,
    })),
    ...projects.map((project) => ({
      url: `${SITE_URL}/projects/${project._id}`,
      lastModified: project.updatedAt,
    })),
    ...posts.map((post) => ({
      url: `${SITE_URL}/blog/${post.slug}`,
      lastModified: post.updatedAt,
    })),
  ];
}
