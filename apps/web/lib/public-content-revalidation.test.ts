import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { SITE_SECRET_HEADER } from "@repo/schemas/site";
import * as nextCache from "next/cache";

const revalidatePathMock = mock((_path: string, _type?: "layout" | "page") => {
  return;
});

mock.module("next/cache", () => ({
  ...nextCache,
  revalidatePath: revalidatePathMock,
}));

const { revalidateCvContent, revalidatePublicContent } = await import(
  "./public-content-revalidation"
);

const REFRESH_URL = "https://site.example/refresh";
const original = {
  REVALIDATE_SECRET: process.env.REVALIDATE_SECRET,
  SITE_REVALIDATE_URL: process.env.SITE_REVALIDATE_URL,
};

function setEnv(name: keyof typeof original, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

let posts: Request[] = [];
let answer: () => Promise<Response>;
const originalFetch = globalThis.fetch;

// The post is not awaited by the caller, so give it time to start and settle.
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  setEnv("REVALIDATE_SECRET", "site-secret");
  setEnv("SITE_REVALIDATE_URL", REFRESH_URL);
  revalidatePathMock.mockClear();
  posts = [];
  answer = async () => new Response(null, { status: 200 });
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        posts.push(new Request(input, init));
        return answer();
      },
      { preconnect: originalFetch.preconnect },
    ),
  );
  spyOn(console, "error").mockImplementation(() => {});
  spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => mock.restore());

afterAll(() => {
  setEnv("REVALIDATE_SECRET", original.REVALIDATE_SECRET);
  setEnv("SITE_REVALIDATE_URL", original.SITE_REVALIDATE_URL);
});

describe("revalidatePublicContent", () => {
  test("posts to the site once, carrying the secret", async () => {
    revalidatePublicContent(["blog"]);
    await settle();

    expect(posts).toHaveLength(1);
    expect(posts[0]?.method).toBe("POST");
    expect(posts[0]?.url).toBe(REFRESH_URL);
    expect(posts[0]?.headers.get(SITE_SECRET_HEADER)).toBe("site-secret");
  });

  test("posts once however many targets change", async () => {
    revalidatePublicContent(["blog", "cv", "now", "projects", "timeline"]);
    await settle();

    expect(posts).toHaveLength(1);
  });

  test("returns the targets without duplicates", () => {
    const targets = revalidatePublicContent(["now", "blog", "now", "blog"]);

    expect(targets).toHaveLength(2);
    expect(new Set(targets)).toEqual(new Set(["now", "blog"]));
  });

  test("does nothing for an empty list", async () => {
    expect(revalidatePublicContent([])).toEqual([]);
    await settle();

    expect(posts).toHaveLength(0);
  });

  test.each(["REVALIDATE_SECRET", "SITE_REVALIDATE_URL"] as const)(
    "posts nothing without %s",
    async (name) => {
      setEnv(name, undefined);

      expect(revalidatePublicContent(["cv"])).toEqual(["cv"]);
      await settle();

      expect(posts).toHaveLength(0);
    },
  );

  test("revalidates no path in this app", async () => {
    revalidatePublicContent(["blog", "cv", "now", "projects", "timeline"]);
    await settle();

    expect(revalidatePathMock).not.toHaveBeenCalled();
  });

  test("survives a site that cannot be reached", async () => {
    answer = async () => {
      throw new TypeError("fetch failed");
    };
    const rejections: unknown[] = [];
    const record = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", record);

    try {
      expect(revalidatePublicContent(["cv"])).toEqual(["cv"]);
      await settle();
    } finally {
      process.off("unhandledRejection", record);
    }

    expect(posts).toHaveLength(1);
    expect(rejections).toEqual([]);
  });

  test.each([401, 500])("survives a %i from the site", async (status) => {
    answer = async () => new Response("no", { status });
    const rejections: unknown[] = [];
    const record = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", record);

    try {
      expect(revalidatePublicContent(["cv"])).toEqual(["cv"]);
      await settle();
    } finally {
      process.off("unhandledRejection", record);
    }

    expect(posts).toHaveLength(1);
    expect(rejections).toEqual([]);
  });
});

describe("revalidateCvContent", () => {
  test("notifies the site without revalidating a path", async () => {
    expect(revalidateCvContent()).toEqual(["cv"]);
    await settle();

    expect(posts).toHaveLength(1);
    expect(posts[0]?.method).toBe("POST");
    expect(posts[0]?.url).toBe(REFRESH_URL);
    expect(posts[0]?.headers.get(SITE_SECRET_HEADER)).toBe("site-secret");
    expect(revalidatePathMock).not.toHaveBeenCalled();
  });
});
