import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { github } from "./product-api";
import {
  detectKey,
  githubDetectQuery,
  githubTreeQuery,
  treeKey,
} from "./product-queries";

let requested: URL[] = [];
let restore: () => void = () => {};

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

beforeEach(() => {
  requested = [];
  const fake: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      requested.push(new URL(urlOf(input), "http://localhost"));
      return Response.json(
        { error: { code: "TEST_STOP", message: "recorded" } },
        { status: 500 },
      );
    },
    { preconnect: globalThis.fetch.preconnect },
  );
  const spy = spyOn(globalThis, "fetch").mockImplementation(fake);
  restore = () => spy.mockRestore();
});

afterEach(() => restore());

async function lastRequest(run: () => Promise<unknown>): Promise<URL> {
  const before = requested.length;
  await run().catch(() => {});
  expect(requested.length).toBe(before + 1);
  const url = requested.at(-1);
  if (!url) throw new Error("no request recorded");
  return url;
}

describe("githubTreeQuery keys", () => {
  test("a path containing | reaches the API as that exact path", async () => {
    const url = await lastRequest(() =>
      githubTreeQuery.load(
        treeKey("denizlg24", "shop", "main", "apps/a|b/web"),
        true,
      ),
    );
    expect(url.searchParams.get("path")).toBe("apps/a|b/web");
    expect(url.searchParams.get("ref")).toBe("main");
  });

  test("the query sends the same request as calling the API directly", async () => {
    const direct = await lastRequest(() =>
      github.tree("denizlg24", "shop", { ref: "feat|x", path: "a||b|" }),
    );
    const viaKey = await lastRequest(() =>
      githubTreeQuery.load(
        treeKey("denizlg24", "shop", "feat|x", "a||b|"),
        true,
      ),
    );
    expect(viaKey.href).toBe(direct.href);
  });

  test("paths differing only around | get different keys", () => {
    expect(treeKey("o", "r", "main", "a|b")).not.toBe(
      treeKey("o", "r", "main|a", "b"),
    );
    expect(treeKey("o", "r", "main", "a|")).not.toBe(
      treeKey("o", "r", "main", "a"),
    );
  });
});

describe("githubDetectQuery keys", () => {
  test("a directory containing | reaches the API as that exact directory", async () => {
    const url = await lastRequest(() =>
      githubDetectQuery.load(
        detectKey("denizlg24", "shop", "main", "apps/a|b", "nextjs"),
        true,
      ),
    );
    expect(url.searchParams.get("dir")).toBe("apps/a|b");
    expect(url.searchParams.get("ref")).toBe("main");
    expect(url.searchParams.get("framework")).toBe("nextjs");
  });

  test("the query sends the same request as calling the API directly", async () => {
    const direct = await lastRequest(() =>
      github.detect("denizlg24", "shop", {
        ref: "main",
        dir: "x|y|z",
        framework: "vite",
      }),
    );
    const viaKey = await lastRequest(() =>
      githubDetectQuery.load(
        detectKey("denizlg24", "shop", "main", "x|y|z", "vite"),
        true,
      ),
    );
    expect(viaKey.href).toBe(direct.href);
  });

  test("a null framework sends no framework", async () => {
    const url = await lastRequest(() =>
      githubDetectQuery.load(
        detectKey("denizlg24", "shop", "main", "apps/a|b", null),
        true,
      ),
    );
    expect(url.searchParams.has("framework")).toBe(false);
    expect(url.searchParams.get("dir")).toBe("apps/a|b");
  });

  test("a null framework matches a direct call without one", async () => {
    const direct = await lastRequest(() =>
      github.detect("denizlg24", "shop", { ref: "main", dir: "web|app" }),
    );
    const viaKey = await lastRequest(() =>
      githubDetectQuery.load(
        detectKey("denizlg24", "shop", "main", "web|app", null),
        true,
      ),
    );
    expect(viaKey.href).toBe(direct.href);
  });

  test("a null framework and a framework get different keys", () => {
    expect(detectKey("o", "r", "main", "dir", null)).not.toBe(
      detectKey("o", "r", "main", "dir", "nextjs"),
    );
  });

  test("a directory with | cannot collide with a framework split", () => {
    expect(detectKey("o", "r", "main", "a|nextjs", null)).not.toBe(
      detectKey("o", "r", "main", "a", "nextjs"),
    );
  });
});
