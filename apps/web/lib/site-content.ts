import { type SiteContent, siteContentSchema } from "@repo/schemas/site";
import { connectDB } from "@/lib/mongodb";
import { getNowPageContent } from "@/lib/now-page";
import { AppSettings, type ILeanAppSettings } from "@/models/AppSettings";
import { Blog } from "@/models/Blog";
import { Project } from "@/models/Project";
import TimelineItem from "@/models/TimelineItem";

/**
 * The published content, and nothing else, for the public site. The schema
 * strips whatever a model grows later, and JSON turns ids and dates into the
 * strings the wire contract names.
 */
export async function getSiteContent(): Promise<SiteContent> {
  await connectDB();
  const [settings, projects, timeline, posts, now] = await Promise.all([
    AppSettings.findById("singleton").lean<ILeanAppSettings>().exec(),
    Project.find({ isActive: true }).sort({ order: 1 }).lean().exec(),
    TimelineItem.find({ isActive: true })
      .sort({ order: 1, createdAt: -1 })
      .lean()
      .exec(),
    Blog.find({ isActive: true }).sort({ createdAt: -1 }).lean().exec(),
    getNowPageContent(),
  ]);

  return siteContentSchema.parse(
    JSON.parse(
      JSON.stringify({
        cvUrl: settings?.cv?.url ?? null,
        projects,
        timeline,
        posts,
        now,
      }),
    ),
  );
}
