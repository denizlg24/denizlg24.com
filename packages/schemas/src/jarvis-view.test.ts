import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import {
  type JarvisView,
  type JarvisViewBlock,
  jarvisPinViewRequestSchema,
  jarvisReorderViewsRequestSchema,
  jarvisViewSchema,
} from "./jarvis-view";

const ok = (schema: z.ZodType, value: unknown) =>
  schema.safeParse(value).success;

const times = <T>(n: number, make: (i: number) => T): T[] =>
  Array.from({ length: n }, (_, i) => make(i));

const TONES = ["neutral", "positive", "negative", "warning", "accent"] as const;

const divider: JarvisViewBlock = { type: "divider" };

const viewWith = (...blocks: unknown[]) => ({
  title: "Today",
  request: "show me today",
  blocks,
});

const blockOk = (block: unknown) => ok(jarvisViewSchema, viewWith(block));

const minimalView: JarvisView = {
  title: "Today",
  request: "show me today",
  blocks: [divider],
};

const statItem = (i: number) => ({ label: `s${i}`, value: `${i}` });
const listItem = (i: number) => ({ title: `item ${i}` });
const point = (i: number) => ({ x: `d${i}`, y: i });
const progressItem = (i: number) => ({ label: `p${i}`, value: i, max: 12 });
const timelineItem = (i: number) => ({ time: `0${i % 10}:00`, title: `t${i}` });
const actionItem = (i: number) => ({ label: `a${i}`, action: { say: "go" } });

describe("view envelope", () => {
  test("accepts a title, request and one block", () => {
    expect(ok(jarvisViewSchema, minimalView)).toBe(true);
  });

  test.each(["title", "request", "blocks"] as const)("requires %s", (key) => {
    const { [key]: _omitted, ...rest } = minimalView;
    expect(ok(jarvisViewSchema, rest)).toBe(false);
  });

  test("caps the title at 80 characters", () => {
    expect(
      ok(jarvisViewSchema, { ...minimalView, title: "x".repeat(80) }),
    ).toBe(true);
    expect(
      ok(jarvisViewSchema, { ...minimalView, title: "x".repeat(81) }),
    ).toBe(false);
  });

  test("caps the request at 500 characters", () => {
    expect(
      ok(jarvisViewSchema, { ...minimalView, request: "x".repeat(500) }),
    ).toBe(true);
    expect(
      ok(jarvisViewSchema, { ...minimalView, request: "x".repeat(501) }),
    ).toBe(false);
  });

  test("takes an optional subtitle of at most 160 characters", () => {
    expect(
      ok(jarvisViewSchema, { ...minimalView, subtitle: "x".repeat(160) }),
    ).toBe(true);
    expect(
      ok(jarvisViewSchema, { ...minimalView, subtitle: "x".repeat(161) }),
    ).toBe(false);
  });

  test("takes 1 to 40 blocks", () => {
    expect(ok(jarvisViewSchema, viewWith())).toBe(false);
    expect(ok(jarvisViewSchema, viewWith(...times(40, () => divider)))).toBe(
      true,
    );
    expect(ok(jarvisViewSchema, viewWith(...times(41, () => divider)))).toBe(
      false,
    );
  });
});

describe("block types", () => {
  test("rejects an unknown block type", () => {
    expect(blockOk({ type: "video", url: "https://example.com/v.mp4" })).toBe(
      false,
    );
  });

  test("rejects a block without a type", () => {
    expect(blockOk({ text: "hello" })).toBe(false);
  });

  test("a heading carries text", () => {
    expect(blockOk({ type: "heading", text: "Agenda" })).toBe(true);
    expect(blockOk({ type: "heading" })).toBe(false);
  });

  test("text takes a primary, secondary or tertiary tone", () => {
    expect(blockOk({ type: "text", text: "hi" })).toBe(true);
    for (const tone of ["primary", "secondary", "tertiary"]) {
      expect(blockOk({ type: "text", text: "hi", tone })).toBe(true);
    }
    expect(blockOk({ type: "text", text: "hi", tone: "accent" })).toBe(false);
    expect(blockOk({ type: "text" })).toBe(false);
  });

  test("a divider takes nothing else", () => {
    expect(blockOk({ type: "divider" })).toBe(true);
  });
});

describe("stats block", () => {
  test("takes 1 to 6 items", () => {
    expect(blockOk({ type: "stats", items: times(1, statItem) })).toBe(true);
    expect(blockOk({ type: "stats", items: times(6, statItem) })).toBe(true);
  });

  test("rejects 7 items", () => {
    expect(blockOk({ type: "stats", items: times(7, statItem) })).toBe(false);
  });

  test("rejects zero items", () => {
    expect(blockOk({ type: "stats", items: [] })).toBe(false);
  });

  test("items take a delta and any of the five tones", () => {
    for (const tone of TONES) {
      expect(
        blockOk({
          type: "stats",
          items: [{ label: "Spend", value: "€42", delta: "+3%", tone }],
        }),
      ).toBe(true);
    }
  });

  test("rejects a tone outside the five", () => {
    expect(
      blockOk({
        type: "stats",
        items: [{ label: "Spend", value: "€42", tone: "danger" }],
      }),
    ).toBe(false);
  });
});

describe("list block", () => {
  test("takes up to 60 items", () => {
    expect(blockOk({ type: "list", items: times(60, listItem) })).toBe(true);
    expect(blockOk({ type: "list", items: times(61, listItem) })).toBe(false);
  });

  test("may be empty", () => {
    expect(blockOk({ type: "list", items: [] })).toBe(true);
  });

  test("items take subtitle, trailing, symbol, tone and action", () => {
    expect(
      blockOk({
        type: "list",
        items: [
          {
            title: "Dentist",
            subtitle: "Rua de Cedofeita",
            trailing: "15:00",
            symbol: "cross.case",
            tone: "warning",
            action: { url: "https://maps.apple.com/?q=dentist" },
          },
        ],
      }),
    ).toBe(true);
  });

  test("items require a title", () => {
    expect(blockOk({ type: "list", items: [{ subtitle: "x" }] })).toBe(false);
  });
});

describe("table block", () => {
  const row = (n: number) => times(n, (i) => `c${i}`);

  test("takes 1 to 6 columns", () => {
    expect(blockOk({ type: "table", columns: row(1), rows: [row(1)] })).toBe(
      true,
    );
    expect(blockOk({ type: "table", columns: row(6), rows: [row(6)] })).toBe(
      true,
    );
    expect(blockOk({ type: "table", columns: [], rows: [] })).toBe(false);
    expect(blockOk({ type: "table", columns: row(7), rows: [] })).toBe(false);
  });

  test("takes up to 60 rows", () => {
    expect(
      blockOk({
        type: "table",
        columns: row(2),
        rows: times(60, () => row(2)),
      }),
    ).toBe(true);
    expect(
      blockOk({
        type: "table",
        columns: row(2),
        rows: times(61, () => row(2)),
      }),
    ).toBe(false);
  });

  test("may have no rows", () => {
    expect(blockOk({ type: "table", columns: row(2), rows: [] })).toBe(true);
  });

  test("rejects a row of more than 6 cells", () => {
    expect(blockOk({ type: "table", columns: row(6), rows: [row(7)] })).toBe(
      false,
    );
  });

  test("aligns columns left or right", () => {
    expect(
      blockOk({
        type: "table",
        columns: row(2),
        rows: [row(2)],
        align: ["left", "right"],
      }),
    ).toBe(true);
    expect(
      blockOk({
        type: "table",
        columns: row(2),
        rows: [row(2)],
        align: ["center", "right"],
      }),
    ).toBe(false);
  });
});

describe("chart block", () => {
  const series = (n: number, points = 3) =>
    times(n, (i) => ({ label: `s${i}`, points: times(points, point) }));

  test.each(["line", "bar", "area"])("draws a %p chart", (kind) => {
    expect(
      blockOk({ type: "chart", kind, unit: "kWh", series: series(1) }),
    ).toBe(true);
  });

  test("rejects another kind", () => {
    expect(blockOk({ type: "chart", kind: "pie", series: series(1) })).toBe(
      false,
    );
  });

  test("rejects a chart with zero series", () => {
    expect(blockOk({ type: "chart", kind: "line", series: [] })).toBe(false);
  });

  test("takes up to 4 series", () => {
    expect(blockOk({ type: "chart", kind: "line", series: series(4) })).toBe(
      true,
    );
    expect(blockOk({ type: "chart", kind: "line", series: series(5) })).toBe(
      false,
    );
  });

  test("a series takes 1 to 120 points", () => {
    expect(blockOk({ type: "chart", kind: "bar", series: series(1, 1) })).toBe(
      true,
    );
    expect(
      blockOk({ type: "chart", kind: "bar", series: series(1, 120) }),
    ).toBe(true);
    expect(blockOk({ type: "chart", kind: "bar", series: series(1, 0) })).toBe(
      false,
    );
    expect(
      blockOk({ type: "chart", kind: "bar", series: series(1, 121) }),
    ).toBe(false);
  });

  test("points are a string x and a number y", () => {
    const withPoint = (p: unknown) => ({
      type: "chart",
      kind: "line",
      series: [{ label: "s", points: [p] }],
    });
    expect(blockOk(withPoint({ x: "Mon", y: 1.5 }))).toBe(true);
    expect(blockOk(withPoint({ x: 1, y: 1.5 }))).toBe(false);
    expect(blockOk(withPoint({ x: "Mon", y: "1.5" }))).toBe(false);
  });
});

describe("progress block", () => {
  test("takes 1 to 12 items", () => {
    expect(blockOk({ type: "progress", items: times(1, progressItem) })).toBe(
      true,
    );
    expect(blockOk({ type: "progress", items: times(12, progressItem) })).toBe(
      true,
    );
    expect(blockOk({ type: "progress", items: [] })).toBe(false);
    expect(blockOk({ type: "progress", items: times(13, progressItem) })).toBe(
      false,
    );
  });

  test("items take a caption and a tone", () => {
    expect(
      blockOk({
        type: "progress",
        items: [
          {
            label: "Steps",
            value: 6400,
            max: 10000,
            caption: "64%",
            tone: "accent",
          },
        ],
      }),
    ).toBe(true);
  });

  test("rejects a max of 0", () => {
    expect(
      blockOk({ type: "progress", items: [{ label: "x", value: 0, max: 0 }] }),
    ).toBe(false);
  });

  test("rejects a negative max", () => {
    expect(
      blockOk({ type: "progress", items: [{ label: "x", value: 0, max: -1 }] }),
    ).toBe(false);
  });

  test("accepts a fractional positive max", () => {
    expect(
      blockOk({
        type: "progress",
        items: [{ label: "x", value: 0.25, max: 0.5 }],
      }),
    ).toBe(true);
  });
});

describe("timeline block", () => {
  test("takes up to 40 items", () => {
    expect(blockOk({ type: "timeline", items: times(40, timelineItem) })).toBe(
      true,
    );
    expect(blockOk({ type: "timeline", items: times(41, timelineItem) })).toBe(
      false,
    );
  });

  test("may be empty", () => {
    expect(blockOk({ type: "timeline", items: [] })).toBe(true);
  });

  test("items take subtitle, tone and action", () => {
    expect(
      blockOk({
        type: "timeline",
        items: [
          {
            time: "09:00",
            title: "Standup",
            subtitle: "Zoom",
            tone: "neutral",
            action: { say: "join standup" },
          },
        ],
      }),
    ).toBe(true);
  });
});

describe("image block", () => {
  test("takes a URL, a caption and an aspect", () => {
    expect(
      blockOk({
        type: "image",
        url: "https://example.com/a.png",
        caption: "Radar",
        aspect: 1.5,
      }),
    ).toBe(true);
  });

  test("rejects a url that is not a URL", () => {
    expect(blockOk({ type: "image", url: "not a url" })).toBe(false);
  });

  test("aspect is positive and at most 4", () => {
    const image = (aspect: number) => ({
      type: "image",
      url: "https://example.com/a.png",
      aspect,
    });
    expect(blockOk(image(4))).toBe(true);
    expect(blockOk(image(0.25))).toBe(true);
    expect(blockOk(image(4.01))).toBe(false);
    expect(blockOk(image(0))).toBe(false);
    expect(blockOk(image(-1))).toBe(false);
  });
});

describe("actions block", () => {
  test("takes 1 to 4 items", () => {
    expect(blockOk({ type: "actions", items: times(1, actionItem) })).toBe(
      true,
    );
    expect(blockOk({ type: "actions", items: times(4, actionItem) })).toBe(
      true,
    );
    expect(blockOk({ type: "actions", items: times(5, actionItem) })).toBe(
      false,
    );
  });

  test("rejects zero items", () => {
    expect(blockOk({ type: "actions", items: [] })).toBe(false);
  });

  test("each item requires an action", () => {
    expect(blockOk({ type: "actions", items: [{ label: "Go" }] })).toBe(false);
  });

  test("items take a symbol", () => {
    expect(
      blockOk({
        type: "actions",
        items: [
          { label: "Call", symbol: "phone", action: { say: "call mum" } },
        ],
      }),
    ).toBe(true);
  });
});

describe("view actions", () => {
  const withAction = (action: unknown) =>
    blockOk({ type: "actions", items: [{ label: "Go", action }] });

  test("say an utterance of at most 500 characters", () => {
    expect(withAction({ say: "x".repeat(500) })).toBe(true);
    expect(withAction({ say: "x".repeat(501) })).toBe(false);
  });

  test("open a url of at most 2000 characters", () => {
    const base = "https://example.com/";
    expect(withAction({ url: base + "x".repeat(2000 - base.length) })).toBe(
      true,
    );
    expect(withAction({ url: base + "x".repeat(2001 - base.length) })).toBe(
      false,
    );
  });

  test("rejects an action that neither says nor opens", () => {
    expect(withAction({})).toBe(false);
    expect(withAction({ run: "shortcut" })).toBe(false);
  });

  test("rejects non-string say and url", () => {
    expect(withAction({ say: 1 })).toBe(false);
    expect(withAction({ url: 1 })).toBe(false);
  });
});

describe("composite view", () => {
  const view: JarvisView = {
    title: "Morning",
    subtitle: "Saturday 5 December",
    request: "brief me for the day",
    blocks: [
      { type: "heading", text: "Weather" },
      { type: "text", text: "Clear, 14°", tone: "secondary" },
      {
        type: "stats",
        items: [
          { label: "High", value: "16°", tone: "positive" },
          { label: "Rain", value: "5%", delta: "-10%" },
        ],
      },
      {
        type: "list",
        items: [
          { title: "Gym", trailing: "08:00", action: { say: "move gym to 9" } },
        ],
      },
      {
        type: "table",
        columns: ["Ticker", "Price"],
        rows: [["AAPL", "231.40"]],
        align: ["left", "right"],
      },
      {
        type: "chart",
        kind: "area",
        unit: "€",
        series: [
          {
            label: "Spend",
            points: [
              { x: "Mon", y: 12 },
              { x: "Tue", y: 30.5 },
            ],
          },
        ],
      },
      {
        type: "progress",
        items: [{ label: "Budget", value: 420, max: 900, caption: "47%" }],
      },
      {
        type: "timeline",
        items: [{ time: "10:00", title: "Call", tone: "accent" }],
      },
      {
        type: "image",
        url: "https://example.com/radar.png",
        caption: "Radar",
        aspect: 2,
      },
      { type: "divider" },
      {
        type: "actions",
        items: [
          { label: "Open maps", symbol: "map", action: { url: "maps://" } },
          { label: "Snooze", action: { say: "snooze the brief" } },
        ],
      },
    ],
  };

  test("parses back to itself", () => {
    expect(jarvisViewSchema.parse(view)).toEqual(view);
  });
});

describe("jarvisPinViewRequestSchema", () => {
  test("accepts a valid view", () => {
    expect(ok(jarvisPinViewRequestSchema, { view: minimalView })).toBe(true);
  });

  test("rejects an invalid view", () => {
    expect(
      ok(jarvisPinViewRequestSchema, { view: { ...minimalView, blocks: [] } }),
    ).toBe(false);
  });

  test("requires the view", () => {
    expect(ok(jarvisPinViewRequestSchema, {})).toBe(false);
  });
});

describe("jarvisReorderViewsRequestSchema", () => {
  test("takes up to 50 ids", () => {
    expect(
      ok(jarvisReorderViewsRequestSchema, { ids: times(50, (i) => `v${i}`) }),
    ).toBe(true);
    expect(
      ok(jarvisReorderViewsRequestSchema, { ids: times(51, (i) => `v${i}`) }),
    ).toBe(false);
  });

  test("accepts an empty order", () => {
    expect(ok(jarvisReorderViewsRequestSchema, { ids: [] })).toBe(true);
  });

  test("rejects an empty id", () => {
    expect(ok(jarvisReorderViewsRequestSchema, { ids: ["v1", ""] })).toBe(
      false,
    );
  });

  test("rejects non-string ids", () => {
    expect(ok(jarvisReorderViewsRequestSchema, { ids: [1, 2] })).toBe(false);
  });

  test("requires ids", () => {
    expect(ok(jarvisReorderViewsRequestSchema, {})).toBe(false);
  });
});
