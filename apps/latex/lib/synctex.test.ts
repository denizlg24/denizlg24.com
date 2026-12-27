import { describe, expect, test } from "bun:test";
import { pageOf, parseSyncTex, sourceAt } from "@/lib/synctex";

/** PDF points to TeX sp: 72 PDF points and 72.27 TeX points to the inch. */
const sp = (points: number, unit = 1) =>
  Math.round((points * 65536 * 72.27) / 72 / unit);

interface Area {
  x: number;
  /** The baseline. */
  y: number;
  width: number;
  height: number;
  depth: number;
}

type Draw = (unit: number) => string[];

const numbers = ({ x, y, width, height, depth }: Area, unit: number) =>
  `${sp(x, unit)},${sp(y, unit)}:${sp(width, unit)},${sp(height, unit)},${sp(depth, unit)}`;

const vbox =
  (tag: number, line: number, area: Area, ...inside: Draw[]): Draw =>
  (unit) => [
    `[${tag},${line}:${numbers(area, unit)}`,
    ...inside.flatMap((draw) => draw(unit)),
    "]",
  ];

const hbox =
  (tag: number, line: number, area: Area, ...inside: Draw[]): Draw =>
  (unit) => [
    `(${tag},${line}:${numbers(area, unit)}`,
    ...inside.flatMap((draw) => draw(unit)),
    ")",
  ];

const glue =
  (tag: number, line: number, x: number, y: number): Draw =>
  (unit) => [`g${tag},${line}:${sp(x, unit)},${sp(y, unit)}`];

const kern =
  (tag: number, line: number, x: number, y: number, width: number): Draw =>
  (unit) => [
    `k${tag},${line}:${sp(x, unit)},${sp(y, unit)}:${sp(width, unit)}`,
  ];

/** A line of type: 10 points above its baseline and 3 below, glue inside. */
const row = (x: number, y: number, width: number): Area => ({
  x,
  y,
  width,
  height: 10,
  depth: 3,
});

const typeset = (
  tag: number,
  line: number,
  area: Area,
  ...inside: Draw[]
): Draw =>
  hbox(
    tag,
    line,
    area,
    glue(tag, line, area.x, area.y),
    glue(tag, line, area.x + area.width / 2, area.y),
    ...inside,
    glue(tag, line, area.x + area.width, area.y),
  );

function file(
  inputs: Record<number, string>,
  sheets: Record<number, Draw[]>,
  unit = 1,
): string {
  return [
    "SyncTeX Version:1",
    ...Object.entries(inputs).map(([tag, path]) => `Input:${tag}:${path}`),
    "Output:pdf",
    "Magnification:1000",
    `Unit:${unit}`,
    "X Offset:0",
    "Y Offset:0",
    "Content:",
    ...Object.entries(sheets).flatMap(([page, inside]) => [
      "!512",
      `{${page}`,
      ...inside.flatMap((draw) => draw(unit)),
      "!1024",
      `}${page}`,
    ]),
    "Postamble:",
    "Count:42",
    "!100",
    "Post scriptum:",
    "",
  ].join("\n");
}

const PAGE: Area = { x: 0, y: 792, width: 612, height: 792, depth: 0 };
const COLUMN: Area = { x: 72, y: 720, width: 468, height: 648, depth: 0 };
/** Where LaTeX says every column and page box came from. */
const END = 60;

const page = (...inside: Draw[]) =>
  vbox(1, END, PAGE, vbox(1, END, COLUMN, ...inside));

const MAIN = { 1: "main.tex" };

function expectLine(place: ReturnType<typeof pageOf>, on: number, line: Area) {
  if (!place) throw new Error("no place on the page");
  const top = line.y - line.height;
  const bottom = line.y + line.depth;
  expect(place.page).toBe(on);
  expect(place.y).toBeLessThanOrEqual(top + 0.5);
  expect(place.y + place.height).toBeGreaterThanOrEqual(bottom - 0.5);
  expect(place.x).toBeLessThanOrEqual(line.x + 0.5);
  expect(place.x + place.width).toBeGreaterThanOrEqual(
    line.x + line.width - 0.5,
  );
  expect(place.height).toBeLessThan((line.height + line.depth) * 1.5);
}

describe("from the page to the source", () => {
  const first = row(72, 100, 468);
  const second = row(72, 130, 468);
  const last = row(72, 400, 300);
  const map = parseSyncTex(
    file(MAIN, {
      1: [
        page(
          typeset(1, 10, first),
          typeset(1, 14, second),
          typeset(1, 30, last),
        ),
      ],
    }),
  );

  test("a click on a line of type gives its source line", () => {
    expect(sourceAt(map, 1, 200, 96)).toEqual({ file: "main.tex", line: 10 });
    expect(sourceAt(map, 1, 200, 126)).toEqual({ file: "main.tex", line: 14 });
    expect(sourceAt(map, 1, 100, 398)).toEqual({ file: "main.tex", line: 30 });
  });

  test("a line reaches from its height above the baseline to its depth below", () => {
    expect(sourceAt(map, 1, 200, 90.5)?.line).toBe(10);
    expect(sourceAt(map, 1, 200, 102.5)?.line).toBe(10);
    expect(sourceAt(map, 1, 200, 120.5)?.line).toBe(14);
    expect(sourceAt(map, 1, 200, 132.5)?.line).toBe(14);
  });

  test("a click between two lines gives the nearer one", () => {
    expect(sourceAt(map, 1, 200, 105)?.line).toBe(10);
    expect(sourceAt(map, 1, 200, 118)?.line).toBe(14);
  });

  test("a click below the text gives the last line, not the page's", () => {
    expect(sourceAt(map, 1, 200, 600)).toEqual({ file: "main.tex", line: 30 });
  });

  test("a click in the top margin gives the first line", () => {
    expect(sourceAt(map, 1, 200, 20)).toEqual({ file: "main.tex", line: 10 });
  });

  test("a click beside a line gives that line", () => {
    expect(sourceAt(map, 1, 30, 98)?.line).toBe(10);
    expect(sourceAt(map, 1, 500, 398)?.line).toBe(30);
  });

  test("a page the map does not have gives nothing", () => {
    expect(sourceAt(map, 2, 200, 96)).toBeNull();
    expect(sourceAt(map, 0, 200, 96)).toBeNull();
    expect(sourceAt(map, -1, 200, 96)).toBeNull();
  });

  test("a page with nothing on it gives nothing", () => {
    expect(
      sourceAt(parseSyncTex(file(MAIN, { 1: [] })), 1, 200, 96),
    ).toBeNull();
  });
});

describe("boxes inside boxes", () => {
  test("the innermost line box wins", () => {
    const map = parseSyncTex(
      file(MAIN, {
        1: [
          page(
            hbox(
              1,
              10,
              row(72, 100, 468),
              glue(1, 10, 80, 100),
              hbox(1, 12, row(200, 100, 60), glue(1, 12, 230, 100)),
              glue(1, 10, 400, 100),
            ),
          ),
        ],
      }),
    );
    expect(sourceAt(map, 1, 230, 96)).toEqual({ file: "main.tex", line: 12 });
    expect(sourceAt(map, 1, 82, 96)).toEqual({ file: "main.tex", line: 10 });
    expect(sourceAt(map, 1, 402, 96)).toEqual({ file: "main.tex", line: 10 });
  });

  test("a row of a table answers for itself, not for the table", () => {
    const rows = [row(100, 212, 200), row(100, 226, 200), row(100, 240, 200)];
    const map = parseSyncTex(
      file(MAIN, {
        1: [
          page(
            hbox(
              1,
              29,
              { x: 100, y: 224, width: 200, height: 22, depth: 19 },
              vbox(
                1,
                29,
                { x: 100, y: 224, width: 200, height: 22, depth: 19 },
                ...rows.map((area, index) => typeset(1, 26 + index, area)),
              ),
            ),
          ),
        ],
      }),
    );
    expect(sourceAt(map, 1, 200, 208)?.line).toBe(26);
    expect(sourceAt(map, 1, 200, 222)?.line).toBe(27);
    expect(sourceAt(map, 1, 200, 236)?.line).toBe(28);
    expectLine(pageOf(map, "main.tex", 27), 1, row(100, 226, 200));
  });
});

describe("from the source to the page", () => {
  const first = row(72, 100, 468);
  const second = row(72, 130, 468);
  const far = row(72, 400, 300);
  const other = row(72, 160, 468);
  const map = parseSyncTex(
    file(
      { 1: "main.tex", 2: "chapters/one.tex" },
      {
        1: [
          page(
            typeset(1, 10, first),
            typeset(1, 15, second),
            typeset(2, 12, other),
            typeset(1, 50, far),
          ),
        ],
      },
    ),
  );

  test("a source line gives the rectangle of its line of type", () => {
    expectLine(pageOf(map, "main.tex", 10), 1, first);
    expectLine(pageOf(map, "main.tex", 15), 1, second);
    expectLine(pageOf(map, "main.tex", 50), 1, far);
  });

  test("the same line number in another file is another place", () => {
    expectLine(pageOf(map, "chapters/one.tex", 12), 1, other);
  });

  test("a line that set nothing gives a neighbour in the same file", () => {
    const place = pageOf(map, "main.tex", 12);
    if (!place) throw new Error("no place on the page");
    const middle = place.y + place.height / 2;
    expect([first, second].some((area) => Math.abs(area.y - middle) < 10)).toBe(
      true,
    );
    expect(place.height).toBeLessThan(20);
  });

  test("a line before the first or after the last still gives a place", () => {
    expectLine(pageOf(map, "main.tex", 1), 1, first);
    expectLine(pageOf(map, "main.tex", 55), 1, far);
    expectLine(pageOf(map, "main.tex", 900), 1, far);
  });

  test("a file that is not in the map gives nothing", () => {
    expect(pageOf(map, "missing.tex", 10)).toBeNull();
  });

  test("an empty map gives nothing", () => {
    const empty = parseSyncTex("");
    expect(pageOf(empty, "main.tex", 1)).toBeNull();
    expect(sourceAt(empty, 1, 10, 10)).toBeNull();
  });

  test("what a line gives leads back to that line", () => {
    for (const line of [10, 15, 50]) {
      const place = pageOf(map, "main.tex", line);
      if (!place) throw new Error("no place on the page");
      expect(
        sourceAt(
          map,
          place.page,
          place.x + place.width / 2,
          place.y + place.height / 2,
        ),
      ).toEqual({ file: "main.tex", line });
    }
  });
});

describe("columns and pages are not lines", () => {
  const left: Area = { x: 54, y: 720, width: 240, height: 648, depth: 0 };
  const right: Area = { ...left, x: 318 };
  const lines = {
    leftTop: row(54, 90, 240),
    leftNext: row(54, 104, 240),
    rightTop: row(318, 90, 240),
    rightEnd: row(318, 300, 100),
  };
  /** The page is a vbox, holding an hbox, holding a vbox for each column. */
  const twoColumns = (lastLine: number) =>
    parseSyncTex(
      file(MAIN, {
        1: [
          vbox(
            1,
            END,
            PAGE,
            hbox(
              1,
              END,
              { x: 54, y: 720, width: 504, height: 648, depth: 0 },
              vbox(
                1,
                END,
                left,
                typeset(1, 10, lines.leftTop),
                typeset(1, 11, lines.leftNext),
              ),
              glue(1, END, 306, 720),
              vbox(
                1,
                END,
                right,
                typeset(1, 40, lines.rightTop),
                typeset(1, lastLine, lines.rightEnd),
              ),
            ),
          ),
        ],
      }),
    );

  test("a click in either column gives the line in that column", () => {
    const map = twoColumns(58);
    expect(sourceAt(map, 1, 100, 86)?.line).toBe(10);
    expect(sourceAt(map, 1, 400, 86)?.line).toBe(40);
    expect(sourceAt(map, 1, 350, 296)?.line).toBe(58);
  });

  test("a click in a column's white space never gives the column's own line", () => {
    const map = twoColumns(58);
    expect(sourceAt(map, 1, 100, 110)?.line).toBe(11);
    expect(sourceAt(map, 1, 350, 500)?.line).toBe(58);
    for (let x = 5; x < 612; x += 50)
      for (let y = 5; y < 792; y += 50)
        expect([10, 11, 40, 58]).toContain(sourceAt(map, 1, x, y)?.line ?? -1);
  });

  test("a line that shares the page's source line is found as a line", () => {
    expectLine(pageOf(twoColumns(END), "main.tex", END), 1, lines.rightEnd);
  });

  test("a source line only the page carries gives a line near it", () => {
    expectLine(pageOf(twoColumns(58), "main.tex", END), 1, lines.rightEnd);
  });

  test("the same holds for a page of one column", () => {
    const only = row(72, 200, 468);
    const map = parseSyncTex(file(MAIN, { 1: [page(typeset(1, 57, only))] }));
    expectLine(pageOf(map, "main.tex", END), 1, only);
    expect(sourceAt(map, 1, 300, 700)?.line).toBe(57);
  });
});

describe("reading the file", () => {
  test("several pages are kept apart", () => {
    const at = row(72, 100, 468);
    const map = parseSyncTex(
      file(MAIN, {
        1: [page(typeset(1, 10, at))],
        2: [page(typeset(1, 20, at))],
        11: [page(typeset(1, 30, at))],
      }),
    );
    expect([...map.keys()].sort((a, b) => a - b)).toEqual([1, 2, 11]);
    expect(sourceAt(map, 1, 200, 96)?.line).toBe(10);
    expect(sourceAt(map, 2, 200, 96)?.line).toBe(20);
    expect(sourceAt(map, 11, 200, 96)?.line).toBe(30);
    expectLine(pageOf(map, "main.tex", 20), 2, at);
    expectLine(pageOf(map, "main.tex", 30), 11, at);
  });

  test("positions are multiplied by the unit", () => {
    const at = row(100, 300, 200);
    const map = parseSyncTex(file(MAIN, { 1: [page(typeset(1, 10, at))] }, 8));
    expectLine(pageOf(map, "main.tex", 10), 1, at);
    expect(sourceAt(map, 1, 150, 296)?.line).toBe(10);
  });

  test("a file first opened halfway through is still named", () => {
    const main = row(72, 100, 468);
    const later = row(72, 130, 468);
    const source = file(MAIN, {
      1: [
        page(
          typeset(1, 10, main),
          () => ["Input:7:chapters/late.tex"],
          typeset(7, 3, later),
        ),
      ],
    });
    const map = parseSyncTex(source);
    expect(sourceAt(map, 1, 200, 126)).toEqual({
      file: "chapters/late.tex",
      line: 3,
    });
    expectLine(pageOf(map, "chapters/late.tex", 3), 1, later);
  });

  test("a paragraph written over several source lines leads to one of them", () => {
    const top = row(72, 100, 468);
    const bottom = row(72, 112, 300);
    /** TeX tags a paragraph's boxes with the line it ended on. */
    const map = parseSyncTex(
      file(MAIN, {
        1: [
          page(
            hbox(
              1,
              14,
              top,
              (unit) => [
                `h1,12:${numbers({ ...top, width: 15, height: 0, depth: 0 }, unit)}`,
              ],
              glue(1, 12, 120, 100),
              kern(1, 12, 160, 100, 1),
              glue(1, 13, 300, 100),
              (unit) => [`$1,13:${sp(320, unit)},${sp(100, unit)}`],
              (unit) => [`x1,13:${sp(400, unit)},${sp(100, unit)}`],
            ),
            hbox(1, 14, bottom, glue(1, 14, 100, 112), glue(1, 14, 200, 112)),
          ),
        ],
      }),
    );
    expect([12, 13, 14]).toContain(sourceAt(map, 1, 130, 96)?.line ?? -1);
    expect(sourceAt(map, 1, 150, 110)?.line).toBe(14);
    expectLine(pageOf(map, "main.tex", 12), 1, top);
    expectLine(pageOf(map, "main.tex", 13), 1, top);
  });

  for (const [name, source] of Object.entries({
    "a JSON error body": '{"error":"There is no such build."}',
    "a JSON error body over several lines":
      '{\n  "error": "There is no such build.",\n  "status": 400\n}\n',
    "an HTML error page": "<!doctype html>\n<h1>502 Bad Gateway</h1>\n",
    "plain words": "Not found\n",
  }))
    test(`${name} gives an empty map`, () => {
      expect([...parseSyncTex(source).keys()]).toEqual([]);
    });

  const valid = file(MAIN, {
    1: [page(typeset(1, 10, row(72, 100, 468)))],
    2: [page(typeset(1, 20, row(72, 100, 468)))],
  });

  test("a file cut off anywhere does not throw", () => {
    for (let length = 0; length <= valid.length; length++) {
      const map = parseSyncTex(valid.slice(0, length));
      sourceAt(map, 1, 200, 96);
      pageOf(map, "main.tex", 10);
    }
  });

  for (const [name, source] of Object.entries({
    "words that are not a map": "hello\nworld\n",
    "a zip's first bytes": "\u0000\u001f\u008b\u0008\u0000\uffff{1\n",
    "closes without opens": `Content:\n]\n)\n}1\n`,
    "a box outside any page": "Input:1:a.tex\nContent:\n(1,2:3,4:5,6,7\n)\n",
    "records with their fields missing":
      "Input:1:a.tex\nContent:\n{1\n[\n(1\n(1,\n(1,2:\n(1,2:3,4\nh1,2:3,4:\ng\nk1\nx\n$\n}1\n",
    "records of letters":
      "Input:x:a.tex\nInput:\nUnit:abc\nContent:\n{one\n[a,b:c,d:e,f,g\n]\n}one\n",
    "a tag nothing named": "Content:\n{1\n(9,2:3,4:5,6,7\ng9,2:3,4\n)\n}1\n",
  }))
    test(`${name} do not throw`, () => {
      const map = parseSyncTex(source);
      sourceAt(map, 1, 1, 1);
      pageOf(map, "a.tex", 2);
    });
});
