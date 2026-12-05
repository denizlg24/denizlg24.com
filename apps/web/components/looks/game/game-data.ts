import { getActiveBlogs } from "@/lib/blog";
import { getActiveProjects } from "@/lib/projects";
import { getTimelineItemsByCategory } from "@/lib/timeline";
import { dateKey } from "./timeline-order";
import type { GameData, GameTimelineItem } from "./types";

export async function loadGameData(cvUrl: string): Promise<GameData> {
  const [projects, blogs, timeline] = await Promise.all([
    getActiveProjects(),
    getActiveBlogs(),
    getTimelineItemsByCategory(),
  ]);

  const items: GameTimelineItem[] = [
    ...timeline.work,
    ...timeline.education,
    ...timeline.personal,
  ]
    .map((item) => ({
      id: String(item._id),
      title: item.title,
      subtitle: item.subtitle,
      dateFrom: item.dateFrom,
      dateTo: item.dateTo || undefined,
      category: item.category,
      logoUrl: item.logoUrl || undefined,
      topics: [...(item.topics ?? [])],
      links: (item.links ?? []).map((link) => ({
        label: link.label,
        url: link.url,
        icon: link.icon,
      })),
    }))
    .sort((a, b) => dateKey(a.dateFrom) - dateKey(b.dateFrom));

  return {
    cvUrl,
    projects: projects.map((project) => ({
      id: project._id,
      title: project.title,
      subtitle: project.subtitle,
      tags: project.tags,
      image: project.images[0],
      featured: project.isFeatured,
      links: project.links.map((link) => ({
        label: link.label,
        url: link.url,
        icon: link.icon,
      })),
    })),
    posts: [...blogs]
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      )
      .map((post) => ({
        slug: post.slug,
        title: post.title,
        excerpt: post.excerpt,
        date: new Date(post.createdAt).toISOString(),
        timeToRead: post.timeToRead,
        tags: post.tags ?? [],
      })),
    timeline: items,
  };
}
