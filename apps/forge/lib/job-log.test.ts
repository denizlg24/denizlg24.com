import { describe, expect, it } from "bun:test";
import { ApiError } from "@repo/cloud-ui/api-error";
import {
  type HostJobLogPage,
  hostJobTerminalInputSchema,
} from "@repo/schemas/cloud";

import { followLog, inputSender, splitInput } from "./job-log";

const PACE_MS = 777;
/** Far more than one answer of the API would hold. */
const FULL = "x".repeat(4 * 1024 * 1024);

function page(
  cursor: number,
  overrides: Partial<HostJobLogPage> = {},
): HostJobLogPage {
  return {
    cursor,
    data: "line\n",
    truncated: false,
    done: false,
    ...overrides,
  };
}

/** Answers reads in order, then ends the log so a test can never hang. */
async function follow(
  answers: (HostJobLogPage | Error)[],
  {
    controller = new AbortController(),
    onPage = () => {},
  }: {
    controller?: AbortController;
    onPage?: (page: HostJobLogPage) => void | Promise<void>;
  } = {},
) {
  const cursors: (number | null)[] = [];
  const pages: HostJobLogPage[] = [];
  const errors: Error[] = [];
  const events: string[] = [];
  const sleeps: number[] = [];
  await followLog({
    read: async (after) => {
      events.push("read");
      const answer = answers[cursors.length] ?? page(999_999, { done: true });
      cursors.push(after);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    onPage: async (read) => {
      pages.push(read);
      events.push("page");
      await onPage(read);
      events.push("shown");
    },
    onError: (error) => {
      errors.push(error);
    },
    signal: controller.signal,
    paceMs: PACE_MS,
    sleep: async (ms) => {
      sleeps.push(ms);
      events.push("sleep");
    },
  });
  return { cursors, pages, errors, events, sleeps };
}

describe("followLog", () => {
  it("starts without a cursor and goes on from the last one", async () => {
    const answers = [page(10), page(25), page(30, { done: true })];
    const { cursors, pages, errors } = await follow(answers);
    expect(cursors).toEqual([null, 10, 25]);
    expect(pages).toEqual(answers);
    expect(errors).toEqual([]);
  });

  it("goes on from a cursor of zero", async () => {
    const { cursors } = await follow([
      page(0, { data: "" }),
      page(5, { done: true }),
    ]);
    expect(cursors).toEqual([null, 0]);
  });

  it("stops at the page that ends the log", async () => {
    const { cursors, pages } = await follow([page(10, { done: true })]);
    expect(cursors).toEqual([null]);
    expect(pages).toHaveLength(1);
  });

  it("reads the next page only once the last one is shown", async () => {
    const { events } = await follow([page(10), page(20, { done: true })], {
      onPage: () => new Promise((resolve) => setTimeout(resolve, 5)),
    });
    expect(events.filter((event) => event !== "sleep")).toEqual([
      "read",
      "page",
      "shown",
      "read",
      "page",
      "shown",
    ]);
  });

  it("waits after a short page", async () => {
    const { events, sleeps } = await follow([
      page(10),
      page(20, { done: true }),
    ]);
    expect(sleeps).toEqual([PACE_MS]);
    expect(events.indexOf("sleep")).toBeGreaterThan(events.indexOf("shown"));
  });

  it("does not wait after a full page", async () => {
    const { sleeps, cursors } = await follow([
      page(FULL.length, { data: FULL }),
      page(FULL.length + 5, { done: true }),
    ]);
    expect(cursors).toEqual([null, FULL.length]);
    expect(sleeps).toEqual([]);
  });

  it.each([
    ["a server error", new ApiError("INTERNAL", "Broken", 500)],
    ["a refusal", new ApiError("RATE_LIMITED", "Slow down", 429)],
    ["a lost connection", new TypeError("fetch failed")],
  ])("retries %s from the same place", async (_name, error) => {
    const { cursors, pages, errors } = await follow([
      page(10),
      error,
      error,
      page(20, { done: true }),
    ]);
    expect(cursors).toEqual([null, 10, 10, 10]);
    expect(pages.map(({ cursor }) => cursor)).toEqual([10, 20]);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]?.message).toBe(error.message);
  });

  it("retries a first read without a cursor", async () => {
    const { cursors } = await follow([
      new ApiError("INTERNAL", "Broken", 502),
      page(10, { done: true }),
    ]);
    expect(cursors).toEqual([null, null]);
  });

  it("stops when the job no longer exists", async () => {
    const { cursors, pages } = await follow([
      page(10),
      new ApiError("NOT_FOUND", "No such job", 404),
    ]);
    expect(cursors).toEqual([null, 10]);
    expect(pages).toHaveLength(1);
  });

  it("stops when aborted while a page is shown", async () => {
    const controller = new AbortController();
    const { cursors } = await follow([page(10)], {
      controller,
      onPage: () => controller.abort(),
    });
    expect(cursors).toEqual([null]);
  });

  it("stops when aborted during a read, without showing anything", async () => {
    const controller = new AbortController();
    let reads = 0;
    const pages: HostJobLogPage[] = [];
    const following = followLog({
      read: (_after, signal) => {
        reads += 1;
        if (reads > 1) return Promise.resolve(page(1, { done: true }));
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        });
      },
      onPage: (read) => {
        pages.push(read);
      },
      onError: () => {},
      signal: controller.signal,
      paceMs: PACE_MS,
      sleep: async () => {},
    });
    controller.abort();
    await following;
    expect(reads).toBe(1);
    expect(pages).toEqual([]);
  });
});

describe("splitInput", () => {
  it.each([
    ["shorter than the limit", "abc", 4, ["abc"]],
    ["as long as the limit", "abcd", 4, ["abcd"]],
    ["one over the limit", "abcde", 4, ["abcd", "e"]],
    ["a multiple of the limit", "abcdefgh", 4, ["abcd", "efgh"]],
  ])("cuts input %s", (_name, data, limit, pieces) => {
    expect(splitInput(data, limit)).toEqual(pieces);
  });

  it("never cuts a surrogate pair in two", () => {
    for (const data of ["😀😀😀😀😀", "a😀😀b😀", "abc😀def😀😀"]) {
      for (const limit of [2, 3, 4, 5]) {
        const pieces = splitInput(data, limit);
        expect(pieces.join("")).toBe(data);
        for (const piece of pieces) {
          expect(piece.length).toBeGreaterThan(0);
          expect(piece.length).toBeLessThanOrEqual(limit);
          expect(piece.isWellFormed()).toBe(true);
        }
      }
    }
  });

  it("gives back nothing for nothing", () => {
    expect(splitInput("").join("")).toBe("");
  });

  it("cuts a long paste into pieces the API takes", () => {
    const paste = "😀 pasted line\r".repeat(1_000);
    const pieces = splitInput(paste);
    expect(pieces.join("")).toBe(paste);
    for (const data of pieces) {
      expect(hostJobTerminalInputSchema.safeParse({ data }).success).toBe(true);
    }
  });
});

describe("inputSender", () => {
  interface Post {
    data: string;
    succeed: () => void;
    fail: (error: Error) => void;
  }

  function sender() {
    const posts: Post[] = [];
    const errors: Error[] = [];
    const send = inputSender(
      (data) =>
        new Promise<void>((succeed, fail) => {
          posts.push({ data, succeed, fail });
        }),
      (error) => {
        errors.push(error);
      },
      0,
    );
    return { posts, errors, send };
  }

  function settle(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 20));
  }

  async function nth(posts: Post[], index: number): Promise<Post> {
    for (let tries = 0; tries < 50; tries += 1) {
      const post = posts[index];
      if (post) return post;
      await settle();
    }
    throw new Error(`no request #${index + 1}; saw ${posts.length}`);
  }

  it("posts what is typed", async () => {
    const { posts, errors, send } = sender();
    send("ls\r");
    const post = await nth(posts, 0);
    post.succeed();
    await settle();
    expect(posts.map(({ data }) => data)).toEqual(["ls\r"]);
    expect(errors).toEqual([]);
  });

  it("joins what is typed during a request into the next one", async () => {
    const { posts, send } = sender();
    send("a");
    const first = await nth(posts, 0);
    send("b");
    send("c");
    send("\r");
    await settle();
    expect(posts).toHaveLength(1);

    first.succeed();
    const second = await nth(posts, 1);
    expect(second.data).toBe("bc\r");

    second.succeed();
    await settle();
    expect(posts).toHaveLength(2);
  });

  it("posts a long paste in order, in pieces the API takes", async () => {
    const { posts, send } = sender();
    const paste = Array.from({ length: 2_500 }, (_, n) => `${n}\r`).join("");
    send(paste);
    let posted = "";
    for (let index = 0; posted.length < paste.length; index += 1) {
      const post = await nth(posts, index);
      expect(posts).toHaveLength(index + 1);
      expect(
        hostJobTerminalInputSchema.safeParse({ data: post.data }).success,
      ).toBe(true);
      posted += post.data;
      post.succeed();
    }
    expect(posted).toBe(paste);
  });

  it("reports a failure and drops what is buffered", async () => {
    const { posts, errors, send } = sender();
    send("rm -r ");
    const first = await nth(posts, 0);
    send("build\r");
    first.fail(new Error("offline"));
    await settle();
    expect(errors.map(({ message }) => message)).toEqual(["offline"]);
    expect(posts).toHaveLength(1);
  });

  it("drops the rest of a paste after a failure", async () => {
    const { posts, errors, send } = sender();
    send("x".repeat(10_000));
    (await nth(posts, 0)).fail(new Error("offline"));
    await settle();
    expect(errors).toHaveLength(1);
    expect(posts).toHaveLength(1);
  });

  it("posts what is typed after a failure", async () => {
    const { posts, send } = sender();
    send("old");
    (await nth(posts, 0)).fail(new Error("offline"));
    await settle();
    send("new");
    expect((await nth(posts, 1)).data).toBe("new");
  });
});
