import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostJobLogPageSchema } from "@repo/schemas/cloud";
import { readLogPage } from "./log";

const base = mkdtempSync(join(tmpdir(), "host-jobs-log-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let path: string;
beforeEach(() => {
  path = join(mkdtempSync(join(base, "case-")), "log");
});

async function page(
  after: number | undefined,
  options: {
    waitMs?: number;
    ended?: boolean | (() => boolean);
    signal?: AbortSignal;
  } = {},
) {
  const { ended = false } = options;
  const result = await readLogPage({
    path,
    after,
    waitMs: options.waitMs ?? 0,
    ended: typeof ended === "function" ? ended : () => ended,
    signal: options.signal ?? new AbortController().signal,
  });
  return hostJobLogPageSchema.parse(result);
}

/** Every page from `after` until the log says it is done. */
async function rest(after: number) {
  const pages: string[] = [];
  let cursor = after;
  for (let count = 0; count < 200; count++) {
    const next = await page(cursor, { ended: true });
    expect(next.cursor).toBeGreaterThanOrEqual(cursor);
    pages.push(next.data);
    cursor = next.cursor;
    if (next.done) return { text: pages.join(""), cursor, pages };
  }
  throw new Error("The log never says it is done");
}

describe("readLogPage without a cursor", () => {
  test("returns a short log whole", async () => {
    writeFileSync(path, "olá\nmundo\n");
    expect(await page(undefined)).toEqual({
      cursor: 11,
      data: "olá\nmundo\n",
      truncated: false,
      done: false,
    });
  });

  test("returns the last 512 KB from a line start", async () => {
    // 524,288 bytes hold 5,242 whole lines of 100 bytes and a part.
    const line = `${"漢".repeat(33)}\n`;
    writeFileSync(path, line.repeat(6_000));
    const result = await page(undefined, { ended: true });
    expect(result.truncated).toBe(true);
    expect(result.cursor).toBe(600_000);
    expect(result.done).toBe(true);
    expect(result.data === line.repeat(5_242)).toBe(true);
  });

  test("a missing file reads as empty", async () => {
    expect(await page(undefined)).toEqual({
      cursor: 0,
      data: "",
      truncated: false,
      done: false,
    });
    expect(await page(0)).toMatchObject({ cursor: 0, data: "", done: false });
    expect((await page(0, { ended: true })).done).toBe(true);
  });
});

describe("readLogPage from a cursor", () => {
  test("goes on exactly where the last page ended", async () => {
    writeFileSync(path, "one\n");
    const first = await page(undefined);
    appendFileSync(path, "twó\n");
    const second = await page(first.cursor);
    expect(second.data).toBe("twó\n");
    expect(second.cursor).toBe(9);
    expect((await page(second.cursor)).data).toBe("");
  });

  test.each([0, 1, 2])(
    "pages of a large log add up to the file, shifted by %i bytes",
    async (shift) => {
      const text = `${"x".repeat(shift)}${"漢字🚀\n".repeat(1_000_000)}`;
      writeFileSync(path, text);
      const { text: read, cursor, pages } = await rest(0);
      expect(pages.length).toBeGreaterThan(1);
      expect(read === text).toBe(true);
      expect(cursor).toBe(statSync(path).size);
    },
  );

  test("keeps back a character until all of it is written", async () => {
    const rocket = new TextEncoder().encode("🚀");
    writeFileSync(path, "ok");
    appendFileSync(path, rocket.subarray(0, 2));
    const first = await page(0);
    expect(first).toMatchObject({ data: "ok", cursor: 2 });
    appendFileSync(path, rocket.subarray(2));
    expect(await page(first.cursor)).toMatchObject({ data: "🚀", cursor: 6 });
  });

  test("bytes that are not UTF-8 do not stop it", async () => {
    writeFileSync(path, Uint8Array.of(0x61, 0xff, 0xfe, 0x0a, 0x62, 0x0a));
    const { text, cursor } = await rest(0);
    expect(cursor).toBe(6);
    expect(text.startsWith("a")).toBe(true);
    expect(text.endsWith("\nb\n")).toBe(true);
  });

  test("an ended log that stops inside a character still gets done", async () => {
    writeFileSync(path, Uint8Array.of(0x6f, 0x6b, 0xf0, 0x9f));
    expect((await rest(0)).text.startsWith("ok")).toBe(true);
  });
});

describe("done", () => {
  test("is false while the job runs, although everything was returned", async () => {
    writeFileSync(path, "all\n");
    expect((await page(0)).done).toBe(false);
  });

  test("is false for an ended job with more to return", async () => {
    writeFileSync(path, "0123456789abcde\n".repeat(1_000_000));
    const first = await page(0, { ended: true });
    expect(first.cursor).toBeLessThan(16_000_000);
    expect(first.done).toBe(false);
  });

  test("never comes before the last output", async () => {
    writeFileSync(path, "");
    let ended = false;
    setTimeout(() => {
      appendFileSync(path, "the last words\n");
      ended = true;
    }, 100);
    let text = "";
    let cursor = 0;
    for (let count = 0; count < 20; count++) {
      const next = await page(cursor, { waitMs: 2_000, ended: () => ended });
      text += next.data;
      cursor = next.cursor;
      if (next.done) break;
    }
    expect(text).toBe("the last words\n");
  });
});

describe("waiting", () => {
  async function timed(action: () => Promise<unknown>): Promise<number> {
    const started = performance.now();
    await action();
    return performance.now() - started;
  }

  test("waits waitMs when nothing comes", async () => {
    writeFileSync(path, "x");
    const took = await timed(async () => {
      expect(await page(1, { waitMs: 400 })).toMatchObject({
        data: "",
        cursor: 1,
        done: false,
      });
    });
    expect(took).toBeWithin(350, 2_500);
  });

  test("does not wait when there is output already", async () => {
    writeFileSync(path, "x");
    expect(await timed(() => page(0, { waitMs: 4_000 }))).toBeLessThan(1_000);
  });

  test("returns early when output comes, into a new file too", async () => {
    setTimeout(() => writeFileSync(path, "new\n"), 150);
    const took = await timed(async () => {
      expect((await page(0, { waitMs: 4_500 })).data).toBe("new\n");
    });
    expect(took).toBeLessThan(3_000);
  });

  test("returns early when the job ends", async () => {
    writeFileSync(path, "x");
    let ended = false;
    setTimeout(() => {
      ended = true;
    }, 150);
    const took = await timed(async () => {
      const next = await page(1, { waitMs: 4_500, ended: () => ended });
      expect(next.done).toBe(true);
    });
    expect(took).toBeLessThan(3_000);
  });

  test("returns early on abort", async () => {
    writeFileSync(path, "x");
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 150);
    const took = await timed(() =>
      page(1, { waitMs: 4_500, signal: controller.signal }).catch(() => {}),
    );
    expect(took).toBeLessThan(3_000);
  });
});
