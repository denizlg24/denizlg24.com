import { describe, expect, test } from "bun:test";
import {
  type HostJobProgressRule,
  hostJobProgressSchema,
} from "@repo/schemas/cloud";
import { ProgressTracker, progressReader } from "./progress";

const rule = (
  template: string,
  total: number | null = null,
): HostJobProgressRule => ({ template, total });

const bytes = (text: string) => new TextEncoder().encode(text);

/** A tracker on a clock that the test moves, in seconds. */
function tracker(given: HostJobProgressRule | null = null) {
  let seconds = 0;
  const follow = new ProgressTracker(given, () => seconds * 1_000);
  return {
    follow,
    at(time: number, text: string, replayed?: boolean) {
      seconds = time;
      follow.push(bytes(text), replayed);
    },
    eta() {
      const etaAt = follow.current?.etaAt;
      return etaAt ? Date.parse(etaAt) / 1_000 : null;
    },
  };
}

describe("progressReader, ::progress lines", () => {
  test.each([
    ["::progress 12/32 some label", 12, 32, "some label"],
    ["::progress 12/32", 12, 32, null],
    ["::progress 1.5/2.25 half", 1.5, 2.25, "half"],
    ["::progress 0/10", 0, 10, null],
    ["::progress 10/10 done", 10, 10, "done"],
  ] as const)("%s", (line, done, total, label) => {
    const expected = { done, total, label };
    expect(progressReader(null)(line)).toEqual(expected);
    expect(progressReader(rule("layer {done}", 99))(line)).toEqual(expected);
  });

  test("done never exceeds total", () => {
    expect(progressReader(null)("::progress 40/32 over")).toEqual({
      done: 32,
      total: 32,
      label: "over",
    });
  });

  test.each(["::progress 0/0", "::progress 3/0 x", "::progress", "12/32", ""])(
    "%p reports nothing",
    (line) => {
      expect(progressReader(null)(line)).toBeNull();
    },
  );
});

describe("progressReader, rule templates", () => {
  const counts = (given: HostJobProgressRule, line: string) => {
    const reading = progressReader(given)(line);
    return reading && [reading.done, reading.total];
  };

  test("uses the rule's total when the line has none", () => {
    expect(counts(rule("layer {done}", 32), "layer 12")).toEqual([12, 32]);
  });

  test("takes the total from the line", () => {
    expect(counts(rule("step {done}/{total}"), "step 7/40")).toEqual([7, 40]);
  });

  test("takes the placeholders in either order", () => {
    expect(
      counts(rule("of {total}, finished {done}"), "of 40, finished 7"),
    ).toEqual([7, 40]);
  });

  test("matches anywhere in the line", () => {
    expect(
      counts(rule("layer {done}", 32), "[12:04:01] proving layer 12 in 3 s"),
    ).toEqual([12, 32]);
    expect(
      counts(rule("| {done}/{total} ["), " 37%|###7  | 12/32 [00:10<00:16]"),
    ).toEqual([12, 32]);
  });

  test("reads the whole number, and no punctuation after it", () => {
    expect(counts(rule("layer {done}", 1_000), "layer 123.")).toEqual([
      123, 1_000,
    ]);
  });

  test.each([
    ["[{done}/{total}] (a+b)*?", "x [3/8] (a+b)*? y", "3/8"],
    ["a.c {done} of {total}", "a.c 3 of 8", "3/8"],
    ["$1 \\d+ ^{done}|{total}$", "$1 \\d+ ^3|8$", "3/8"],
    ["{n} {done}/{total} {2,3}", "{n} 3/8 {2,3}", "3/8"],
  ])("takes %s literally", (template, line, expected) => {
    expect(counts(rule(template), line)?.join("/")).toBe(expected);
  });

  test.each([
    ["a.c {done} of {total}", "abc 3 of 8"],
    ["x|{done}/{total}", "3/8"],
    ["(step) {done}/{total}", "step 3/8"],
    ["layer {done}/{total}", "layer three of eight"],
    ["layer {done}/{total}", "nothing here"],
    ["layer {done}/{total}", "layer 0/0"],
  ])("%s does not match %p", (template, line) => {
    expect(progressReader(rule(template))(line)).toBeNull();
  });

  test("done never exceeds total", () => {
    expect(counts(rule("layer {done}", 32), "layer 33")).toEqual([32, 32]);
  });
});

describe("ProgressTracker, reading", () => {
  test("starts with nothing", () => {
    expect(new ProgressTracker(null).current).toBeNull();
  });

  test("keeps the last report and when it came", () => {
    const { follow, at } = tracker();
    at(5, "::progress 1/10 first\nnoise\n::progress 4/10 second\nnoise\n");
    expect(follow.current).toMatchObject({
      done: 4,
      total: 10,
      label: "second",
    });
    expect(Date.parse(follow.current?.at ?? "")).toBe(5_000);
  });

  test("takes one byte at a time, inside characters too", () => {
    const { follow } = tracker();
    for (const byte of bytes("olá\n::progress 3/10 olá 漢字 🚀\n")) {
      follow.push(Uint8Array.of(byte));
    }
    expect(follow.current).toMatchObject({
      done: 3,
      total: 10,
      label: "olá 漢字 🚀",
    });
  });

  test("a carriage return alone ends a line", () => {
    const { follow, at } = tracker(rule("step {done}/{total}"));
    at(0, "step 1/10\rstep 2/10\rstep 3/10");
    expect(follow.current?.done).toBe(2);
    at(1, "\r");
    expect(follow.current?.done).toBe(3);
  });

  test("a label does not keep the carriage return of \\r\\n", () => {
    const { follow, at } = tracker();
    at(0, "::progress 1/3 compile\r\n");
    expect(follow.current?.label).toBe("compile");
  });

  test("an unfinished line waits for its end", () => {
    const { follow, at } = tracker();
    at(0, "::progress 1/1");
    expect(follow.current).toBeNull();
    at(1, "0");
    expect(follow.current).toBeNull();
    at(2, "\n");
    expect(follow.current).toMatchObject({ done: 1, total: 10 });
  });

  test("ignores colour escapes, also around the numbers", () => {
    const { follow, at } = tracker(rule("step {done}/{total}"));
    at(0, "\u001b[38;2;1;2;3m::progress 3/10 \u001b[1mlink\u001b[0m\n");
    expect(follow.current).toMatchObject({ done: 3, total: 10, label: "link" });
    at(1, "step \u001b[1;32m4\u001b[0m/\u001b[2m10\u001b[0m\n");
    expect(follow.current).toMatchObject({ done: 4, total: 10 });
  });

  test("ignores a colour escape cut in two by a chunk", () => {
    const { follow, at } = tracker(rule("step {done}/{total}"));
    at(0, "step \u001b[1;");
    at(0, "32m4\u001b[0m/10\n");
    expect(follow.current).toMatchObject({ done: 4, total: 10 });
  });
});

// The contract takes plain templates so that no job can hang the daemon.
describe("ProgressTracker, hostile output", () => {
  test("a megabyte of long numbers does not hang it", () => {
    const { at } = tracker(rule("{done}/{total}"));
    const output = `${"7".repeat(3_999)}\n`.repeat(250);
    const started = performance.now();
    at(0, output);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test("a very long line of digits does not hang it", () => {
    const { follow, at } = tracker(rule("{done}/{total}"));
    const started = performance.now();
    at(0, `${"7".repeat(60_000)}\n3/10\n`);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(follow.current).toMatchObject({ done: 3, total: 10 });
  });

  test("a long line without an end is not read again with every chunk", () => {
    const { follow, at } = tracker(rule("step {done}/{total}"));
    const started = performance.now();
    for (let count = 0; count < 1_000; count++) at(0, "x".repeat(10_000));
    at(0, "\nstep 3/10\n");
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(follow.current).toMatchObject({ done: 3, total: 10 });
  });
});

describe("ProgressTracker, ETA", () => {
  test("extrapolates the pace since the first report", () => {
    const { at, eta } = tracker();
    at(0, "::progress 1/10\n");
    expect(eta()).toBeNull();
    at(10, "::progress 2/10\n");
    // One in 10 s, eight to go.
    expect(eta()).toBe(90);
  });

  test("averages over every report, not the last two", () => {
    const { at, eta } = tracker();
    at(0, "::progress 0/10\n");
    at(10, "::progress 1/10\n");
    at(40, "::progress 2/10\n");
    // Two in 40 s, eight to go: 160 s.
    expect(eta()).toBe(200);
  });

  test("stays null until the count has grown", () => {
    const { at, eta } = tracker();
    at(0, "::progress 1/10\n");
    at(10, "::progress 1/10\n");
    expect(eta()).toBeNull();
    at(20, "::progress 2/10\n");
    // One in 20 s since the first report, eight to go.
    expect(eta()).toBe(180);
  });

  test("starts over when the count falls", () => {
    const { at, eta } = tracker();
    at(0, "::progress 5/10\n");
    at(10, "::progress 6/10\n");
    at(20, "::progress 1/10\n");
    expect(eta()).toBeNull();
    at(30, "::progress 2/10\n");
    expect(eta()).toBe(110);
  });

  test("replayed output gives progress without an ETA", () => {
    const { follow, at, eta } = tracker();
    at(0, "::progress 1/10\n", true);
    at(10, "::progress 5/10\n", true);
    expect(follow.current).toMatchObject({ done: 5, total: 10 });
    expect(eta()).toBeNull();
  });

  test("replayed output does not count towards the pace", () => {
    const { at, eta } = tracker();
    at(0, "::progress 1/10\n::progress 5/10\n", true);
    at(10, "::progress 6/10\n");
    expect(eta()).toBeNull();
    at(20, "::progress 7/10\n");
    // One in 10 s between the live reports, three to go.
    expect(eta()).toBe(50);
  });
});

describe("ProgressTracker, numbers out of range", () => {
  const DAY = 86_400;
  const long = "9".repeat(400);

  test("gives an ETA up to a year ahead and none beyond", () => {
    const near = tracker(rule("item {done}", 302));
    near.at(0, "item 1\n");
    near.at(DAY, "item 2\n");
    // One a day, 300 to go.
    expect(near.eta()).toBe(301 * DAY);
    const far = tracker(rule("item {done}", 402));
    far.at(0, "item 1\n");
    far.at(DAY, "item 2\n");
    expect(far.follow.current).toMatchObject({ done: 2, etaAt: null });
  });

  test.each([1e11, 1e12, 1e15, 1e300, Number.MAX_VALUE])(
    "the total %p of a rule leaves a valid progress without an ETA",
    (total) => {
      const { follow, at } = tracker(rule("item {done}", total));
      at(0, "item 1\n");
      at(10, "item 2\n");
      const { current } = follow;
      if (current) {
        expect(hostJobProgressSchema.parse(current)).toEqual(current);
        expect(current.etaAt).toBeNull();
      }
    },
  );

  test("still follows a total of 1e11", () => {
    const { follow, at } = tracker(rule("item {done}", 1e11));
    at(0, "item 7\n");
    expect(follow.current).toMatchObject({ done: 7, total: 1e11 });
  });

  test.each([
    `::progress 1/${long}`,
    `::progress ${long}/${long}`,
    `::progress ${long}/10`,
    `::progress 1/1${"0".repeat(15)}`,
    `::progress 1.${long}/2.${long}`,
    `::progress 0.${"0".repeat(400)}1/0.${"0".repeat(400)}1`,
    `step 1/${long}`,
    `step ${long}/10`,
    "::progress NaN/Infinity",
    "::progress 1e400/1e400",
    "::progress -1/10",
  ])("never throws and stays valid after %p", (line) => {
    const { follow, at } = tracker(rule("step {done}/{total}"));
    at(0, "::progress 1/10\n");
    at(1, `${line}\n`);
    at(2, `${line}\n::progress 2/10\n${line}\n`);
    const { current } = follow;
    expect(current).toEqual(hostJobProgressSchema.parse(current));
    const reading = progressReader(rule("step {done}/{total}"))(line);
    if (reading) {
      expect(reading.done).toBeFinite();
      expect(reading.total).toBeFinite();
    }
  });

  test("two reports in one instant, or a clock set back, stay valid", () => {
    const { follow, at } = tracker();
    for (const time of [100, 100, 50]) {
      at(time, `::progress ${200 - time}/1000\n`);
      at(time, `::progress ${201 - time}/1000\n`);
      expect(follow.current).toEqual(
        hostJobProgressSchema.parse(follow.current),
      );
    }
  });
});
