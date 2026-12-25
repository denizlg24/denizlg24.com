import { describe, expect, it } from "bun:test";
import type { IBlog } from "./blog";
import type { INowPage, IProject, ITimelineItem } from "./project";
import { siteContentSchema } from "./site";

const project: IProject = {
  _id: "project-1",
  title: "Forge",
  subtitle: "A deployment host",
  images: ["https://files.example/forge.png"],
  media: ["https://files.example/forge.mp4"],
  modelUrl: "https://files.example/forge.glb",
  links: [
    {
      _id: "link-1",
      label: "Source",
      url: "https://github.com/example/forge",
      icon: "github",
    },
  ],
  sourceRepository: {
    provider: "github",
    owner: "example",
    repo: "forge",
    url: "https://github.com/example/forge",
  },
  markdown: "# Forge",
  tags: ["bun"],
  topicGroups: ["Infrastructure"],
  isActive: true,
  isFeatured: true,
  order: 3,
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

const timelineItem: ITimelineItem = {
  _id: "timeline-1",
  title: "Engineer",
  subtitle: "Somewhere",
  logoUrl: "https://files.example/logo.png",
  dateFrom: "2025-01-01T00:00:00.000Z",
  dateTo: "2026-01-01T00:00:00.000Z",
  topics: ["infrastructure"],
  category: "work",
  order: 1,
  isActive: true,
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

const post: IBlog = {
  _id: "post-1",
  slug: "hello",
  title: "Hello",
  excerpt: "First",
  content: "Text",
  timeToRead: 1,
  media: ["https://files.example/hello.png"],
  tags: ["life"],
  references: [{ label: "Source", url: "https://example.com" }],
  isActive: true,
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-02T10:00:00.000Z",
};

const now: INowPage = {
  _id: "now-1",
  content: "Building",
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-12-02T10:00:00.000Z",
};

const stored = {
  cvUrl: "https://files.example/cv.pdf",
  projects: [project],
  timeline: [timelineItem],
  posts: [post],
  now,
};

describe("siteContentSchema", () => {
  it("keeps only what the site renders from full records", () => {
    expect(siteContentSchema.parse(stored)).toEqual({
      cvUrl: "https://files.example/cv.pdf",
      projects: [
        {
          _id: "project-1",
          title: "Forge",
          subtitle: "A deployment host",
          images: ["https://files.example/forge.png"],
          links: [
            {
              _id: "link-1",
              label: "Source",
              url: "https://github.com/example/forge",
              icon: "github",
            },
          ],
          markdown: "# Forge",
          tags: ["bun"],
          topicGroups: ["Infrastructure"],
          isFeatured: true,
          updatedAt: "2026-12-01T10:00:00.000Z",
        },
      ],
      timeline: [
        {
          _id: "timeline-1",
          title: "Engineer",
          subtitle: "Somewhere",
          dateFrom: "2025-01-01T00:00:00.000Z",
          dateTo: "2026-01-01T00:00:00.000Z",
          category: "work",
        },
      ],
      posts: [
        {
          _id: "post-1",
          slug: "hello",
          title: "Hello",
          excerpt: "First",
          content: "Text",
          timeToRead: 1,
          tags: ["life"],
          references: [{ label: "Source", url: "https://example.com" }],
          createdAt: "2026-11-01T10:00:00.000Z",
          updatedAt: "2026-11-02T10:00:00.000Z",
        },
      ],
      now: { content: "Building", updatedAt: "2026-12-02T10:00:00.000Z" },
    });
  });

  it("strips publication state from projects, timeline and posts", () => {
    const parsed = siteContentSchema.parse(stored);

    expect(parsed.projects[0]).not.toHaveProperty("isActive");
    expect(parsed.projects[0]).not.toHaveProperty("order");
    expect(parsed.timeline[0]).not.toHaveProperty("isActive");
    expect(parsed.timeline[0]).not.toHaveProperty("order");
    expect(parsed.posts[0]).not.toHaveProperty("isActive");
  });

  it("strips unknown top-level keys", () => {
    expect(
      siteContentSchema.parse({ ...stored, contacts: [{ name: "Jane" }] }),
    ).not.toHaveProperty("contacts");
  });

  it("accepts a site without a CV, a now page or any records", () => {
    const empty = {
      cvUrl: null,
      projects: [],
      timeline: [],
      posts: [],
      now: null,
    };

    expect(siteContentSchema.parse(empty)).toEqual(empty);
  });

  it("refuses content whose CV address is missing rather than null", () => {
    const { cvUrl: _cvUrl, ...withoutCv } = stored;

    expect(siteContentSchema.safeParse(withoutCv).success).toBe(false);
  });
});
