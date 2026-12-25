import type { SiteContent } from "@repo/schemas/site";

/** `SITE_CONTENT=sample`: builds and local work with no admin running. */
export const sampleContent: SiteContent = {
  cvUrl: null,
  projects: [
    {
      _id: "000000000000000000000001",
      title: "Self-Hosted Infrastructure",
      subtitle: "A deployment platform, a cloud and an identity provider.",
      images: [],
      links: [
        {
          _id: "000000000000000000000011",
          label: "Repository",
          url: "https://github.com/denizlg24/denizlg24.com",
          icon: "github",
        },
      ],
      markdown: "## One host\n\nEverything runs on **one machine**.",
      tags: ["Self-Hosted", "Bun", "PostgreSQL", "MCP"],
      isFeatured: true,
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    {
      _id: "000000000000000000000002",
      title: "Stockwatcher",
      subtitle: "A market workspace with an analyst that cites every number.",
      images: [],
      links: [],
      markdown: "## Research\n\nInline maths: $P/E = 12$.",
      tags: ["Next.js", "AI", "PostgreSQL"],
      isFeatured: true,
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    {
      _id: "000000000000000000000003",
      title: "Envoy",
      subtitle: "Git for environment files.",
      images: [],
      links: [],
      markdown: "```bash\nenvy commit -m 'rotate keys'\n```",
      tags: ["Rust", "CLI Tool", "Next.js"],
      isFeatured: false,
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
  ],
  timeline: [
    {
      _id: "000000000000000000000021",
      title: "INESC TEC",
      subtitle: "AI-based compilation for custom hardware",
      dateFrom: "Feb 2026",
      dateTo: "Jun 2026",
      category: "work",
    },
    {
      _id: "000000000000000000000022",
      title: "DTU",
      subtitle: "MSc in Computer Science and Engineering",
      dateFrom: "Sep 2026",
      category: "education",
    },
  ],
  posts: [
    {
      _id: "000000000000000000000031",
      slug: "sample-post",
      title: "A sample post",
      excerpt: "Used when no admin is running.",
      content: "## Heading\n\nA paragraph with `code`.",
      timeToRead: 2,
      tags: ["Meta"],
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
  ],
  now: {
    content: "Building this page.",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
};
