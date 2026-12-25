import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import type { SiteContent } from "@repo/schemas/site";

const content: SiteContent = {
  cvUrl: "https://files.example/cv.pdf",
  projects: [
    {
      _id: "project-1",
      title: "Forge — deploys",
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
      dateFrom: "2026-01-01T00:00:00.000Z",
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
      createdAt: "2026-11-01T10:00:00.000Z",
      updatedAt: "2026-11-02T10:00:00.000Z",
    },
  ],
  now: { content: "Building", updatedAt: "2026-12-02T10:00:00.000Z" },
};

const getSiteContentMock = mock(async (): Promise<SiteContent> => content);

mock.module("@/lib/site-content", () => ({
  getSiteContent: getSiteContentMock,
}));

const { GET } = await import("./route");

beforeEach(() => {
  getSiteContentMock.mockReset();
  getSiteContentMock.mockResolvedValue(content);
  spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => mock.restore());

describe("GET /api/public/site", () => {
  test("returns the site content uncached", async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual(content);
  });

  test("returns a site with nothing published", async () => {
    const empty: SiteContent = {
      cvUrl: null,
      projects: [],
      timeline: [],
      posts: [],
      now: null,
    };
    getSiteContentMock.mockResolvedValue(empty);

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(empty);
  });

  test("answers 500 with an error when the content cannot be read", async () => {
    getSiteContentMock.mockRejectedValue(new Error("db down"));

    const response = await GET();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: expect.any(String) });
  });
});
