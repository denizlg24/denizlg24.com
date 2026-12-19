import { describe, expect, test } from "bun:test";

import {
  type AnsiColor,
  type AnsiSegment,
  type AnsiStyle,
  ansiCss,
  applySgr,
  PLAIN_STYLE,
  parseAnsi,
  sameStyle,
  stripAnsi,
} from "./ansi";

const ESC = "\x1b";
const BEL = "\x07";

function sgr(params: string): string {
  return `${ESC}[${params}m`;
}

function palette(index: number): AnsiColor {
  return { kind: "palette", index };
}

function style(overrides: Partial<AnsiStyle> = {}): AnsiStyle {
  return {
    fg: null,
    bg: null,
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    ...overrides,
  };
}

function run(text: string, overrides: Partial<AnsiStyle> = {}): AnsiSegment {
  return { ...style(overrides), text };
}

function texts(segments: readonly AnsiSegment[]): string {
  return segments.map((segment) => segment.text).join("");
}

describe("PLAIN_STYLE", () => {
  test("has no colours and no attributes", () => {
    expect(PLAIN_STYLE).toEqual(style());
  });
});

describe("parseAnsi plain text", () => {
  test("a line without escapes is one plain run", () => {
    expect(parseAnsi("hello world")).toEqual([run("hello world")]);
  });

  test("an empty line has no runs", () => {
    expect(parseAnsi("")).toEqual([]);
  });

  test("a line of only escapes has no runs", () => {
    expect(parseAnsi(`${sgr("31")}${sgr("0")}${ESC}[K`)).toEqual([]);
  });
});

describe("parseAnsi SGR attributes", () => {
  test.each([
    ["1", { bold: true }],
    ["2", { dim: true }],
    ["3", { italic: true }],
    ["4", { underline: true }],
  ] as const)("SGR %s sets its attribute", (code, expected) => {
    expect(parseAnsi(`${sgr(code)}x`)).toEqual([run("x", expected)]);
  });

  test("SGR 22 clears bold and dim", () => {
    expect(parseAnsi(`${sgr("1;2")}a${sgr("22")}b`)).toEqual([
      run("a", { bold: true, dim: true }),
      run("b"),
    ]);
  });

  test("SGR 23 clears italic", () => {
    expect(parseAnsi(`${sgr("3")}a${sgr("23")}b`)).toEqual([
      run("a", { italic: true }),
      run("b"),
    ]);
  });

  test("SGR 24 clears underline", () => {
    expect(parseAnsi(`${sgr("4")}a${sgr("24")}b`)).toEqual([
      run("a", { underline: true }),
      run("b"),
    ]);
  });

  test("SGR 0 resets everything", () => {
    expect(parseAnsi(`${sgr("1;3;4;31;42")}a${sgr("0")}b`)).toEqual([
      run("a", {
        bold: true,
        italic: true,
        underline: true,
        fg: palette(1),
        bg: palette(2),
      }),
      run("b"),
    ]);
  });

  test("an empty SGR resets everything", () => {
    expect(parseAnsi(`${sgr("1;31")}a${ESC}[mb`)).toEqual([
      run("a", { bold: true, fg: palette(1) }),
      run("b"),
    ]);
  });

  test("a parameter outside the supported set leaves the style alone", () => {
    expect(parseAnsi(`${sgr("1;5")}x`)).toEqual([run("x", { bold: true })]);
  });
});

describe("parseAnsi colours", () => {
  test.each([0, 1, 2, 3, 4, 5, 6, 7])(
    "SGR 3%i is foreground palette slot %i",
    (n) => {
      expect(parseAnsi(`${sgr(`${30 + n}`)}x`)).toEqual([
        run("x", { fg: palette(n) }),
      ]);
    },
  );

  test.each([0, 1, 2, 3, 4, 5, 6, 7])(
    "SGR 4%i is background palette slot %i",
    (n) => {
      expect(parseAnsi(`${sgr(`${40 + n}`)}x`)).toEqual([
        run("x", { bg: palette(n) }),
      ]);
    },
  );

  test.each([0, 1, 2, 3, 4, 5, 6, 7])(
    "SGR 9%i is bright foreground slot 8+%i",
    (n) => {
      expect(parseAnsi(`${sgr(`${90 + n}`)}x`)).toEqual([
        run("x", { fg: palette(8 + n) }),
      ]);
    },
  );

  test.each([0, 1, 2, 3, 4, 5, 6, 7])(
    "SGR 10%i is bright background slot 8+%i",
    (n) => {
      expect(parseAnsi(`${sgr(`${100 + n}`)}x`)).toEqual([
        run("x", { bg: palette(8 + n) }),
      ]);
    },
  );

  test("SGR 39 resets only the foreground", () => {
    expect(parseAnsi(`${sgr("1;31;44")}a${sgr("39")}b`)).toEqual([
      run("a", { bold: true, fg: palette(1), bg: palette(4) }),
      run("b", { bold: true, bg: palette(4) }),
    ]);
  });

  test("SGR 49 resets only the background", () => {
    expect(parseAnsi(`${sgr("31;44")}a${sgr("49")}b`)).toEqual([
      run("a", { fg: palette(1), bg: palette(4) }),
      run("b", { fg: palette(1) }),
    ]);
  });

  test("38;5;n sets a 256-colour foreground", () => {
    expect(parseAnsi(`${sgr("38;5;208")}x`)).toEqual([
      run("x", { fg: palette(208) }),
    ]);
  });

  test("48;5;n sets a 256-colour background", () => {
    expect(parseAnsi(`${sgr("48;5;17")}x`)).toEqual([
      run("x", { bg: palette(17) }),
    ]);
  });

  test("38;2;r;g;b sets a truecolor foreground", () => {
    expect(parseAnsi(`${sgr("38;2;10;20;30")}x`)).toEqual([
      run("x", { fg: { kind: "rgb", r: 10, g: 20, b: 30 } }),
    ]);
  });

  test("48;2;r;g;b sets a truecolor background", () => {
    expect(parseAnsi(`${sgr("48;2;255;128;0")}x`)).toEqual([
      run("x", { bg: { kind: "rgb", r: 255, g: 128, b: 0 } }),
    ]);
  });

  test("an extended colour followed by more parameters applies them all", () => {
    expect(parseAnsi(`${sgr("38;5;196;1;48;2;1;2;3;4")}x`)).toEqual([
      run("x", {
        fg: palette(196),
        bold: true,
        bg: { kind: "rgb", r: 1, g: 2, b: 3 },
        underline: true,
      }),
    ]);
  });

  test("a later colour replaces an earlier one", () => {
    expect(parseAnsi(`${sgr("31")}a${sgr("32")}b`)).toEqual([
      run("a", { fg: palette(1) }),
      run("b", { fg: palette(2) }),
    ]);
  });
});

describe("parseAnsi other escapes", () => {
  test("erase-line CSI is dropped", () => {
    expect(parseAnsi(`ab${ESC}[Kcd`)).toEqual([run("abcd")]);
  });

  test("cursor-movement and erase-display CSI are dropped", () => {
    expect(parseAnsi(`${ESC}[2J${ESC}[1;1Ha${ESC}[1Ab${ESC}[?25l`)).toEqual([
      run("ab"),
    ]);
  });

  test("an OSC ending in BEL is dropped", () => {
    expect(parseAnsi(`a${ESC}]0;window title${BEL}b`)).toEqual([run("ab")]);
  });

  test("an OSC ending in ST is dropped", () => {
    expect(parseAnsi(`a${ESC}]8;;https://example.com${ESC}\\b`)).toEqual([
      run("ab"),
    ]);
  });

  test("two-byte escapes are dropped", () => {
    expect(parseAnsi(`a${ESC}7b${ESC}=c`)).toEqual([run("abc")]);
  });

  test("a two-byte escape with a final byte in @-_ is dropped", () => {
    expect(parseAnsi(`a${ESC}Mb${ESC}Dc`)).toEqual([run("abc")]);
  });

  test("a dropped escape keeps the style around it", () => {
    expect(parseAnsi(`${sgr("31")}ab${ESC}[Kcd`)).toEqual([
      run("abcd", { fg: palette(1) }),
    ]);
  });
});

describe("parseAnsi runs", () => {
  test("adjacent runs of the same style merge", () => {
    expect(
      parseAnsi(`${sgr("31")}a${sgr("31")}b${sgr("0")}${sgr("31")}c`),
    ).toEqual([run("abc", { fg: palette(1) })]);
  });

  test("a style that changes before any text emits no empty run", () => {
    expect(parseAnsi(`${sgr("31")}${sgr("32")}x${sgr("0")}`)).toEqual([
      run("x", { fg: palette(2) }),
    ]);
  });

  test("no run is ever empty", () => {
    const line = `${sgr("1")}${sgr("31")}a${sgr("0")}${sgr("0")}${ESC}[K${sgr("32")}b${sgr("0")}`;
    const segments = parseAnsi(line);
    expect(segments.every((segment) => segment.text.length > 0)).toBe(true);
    expect(texts(segments)).toBe("ab");
  });

  test("no two adjacent runs share a style", () => {
    const line = `${sgr("31")}a${sgr("1")}b${sgr("22")}c${sgr("0")}d${sgr("39")}e`;
    const segments = parseAnsi(line);
    for (let i = 1; i < segments.length; i += 1) {
      const previous = segments[i - 1];
      const current = segments[i];
      if (previous && current) {
        expect(sameStyle(previous, current)).toBe(false);
      }
    }
    expect(segments).toEqual([
      run("a", { fg: palette(1) }),
      run("b", { fg: palette(1), bold: true }),
      run("c", { fg: palette(1) }),
      run("de"),
    ]);
  });

  test("an initial style carries over from a previous line", () => {
    expect(parseAnsi("x", style({ fg: palette(1), bold: true }))).toEqual([
      run("x", { fg: palette(1), bold: true }),
    ]);
  });

  test("an initial style can be reset inside the line", () => {
    expect(parseAnsi(`a${sgr("0")}b`, style({ fg: palette(3) }))).toEqual([
      run("a", { fg: palette(3) }),
      run("b"),
    ]);
  });
});

describe("parseAnsi carriage returns", () => {
  test("only the text after the last carriage return shows", () => {
    expect(texts(parseAnsi("progress 10%\rprogress 100%"))).toBe(
      "progress 100%",
    );
  });

  test("several carriage returns keep only the last frame", () => {
    expect(texts(parseAnsi("1/3\r2/3\r3/3"))).toBe("3/3");
  });

  test("a trailing carriage return keeps the last non-empty frame", () => {
    expect(texts(parseAnsi("first\rsecond\r"))).toBe("second");
  });

  test("a progress redraw with erase-line shows only the final frame", () => {
    expect(texts(parseAnsi(`50%\r${ESC}[K75%\r${ESC}[K100%`))).toBe("100%");
  });
});

describe("stripAnsi", () => {
  test("removes SGR, CSI and OSC escapes", () => {
    expect(
      stripAnsi(
        `${ESC}]0;title${BEL}${sgr("1;31")}ERROR${sgr("0")} failed${ESC}[K`,
      ),
    ).toBe("ERROR failed");
  });

  test("leaves plain text alone", () => {
    expect(stripAnsi("plain text")).toBe("plain text");
  });

  test("an empty line stays empty", () => {
    expect(stripAnsi("")).toBe("");
  });

  test("shows only the text after the last carriage return", () => {
    expect(stripAnsi("10%\r100%")).toBe("100%");
  });

  test.each([
    "plain",
    `${sgr("31")}red${sgr("0")} and ${sgr("38;2;1;2;3")}rgb`,
    `a${ESC}[Kb${ESC}]0;t${BEL}c`,
    "x\ry\rz",
    "",
  ])("equals the concatenated text of parseAnsi's runs: %p", (line) => {
    expect(stripAnsi(line)).toBe(texts(parseAnsi(line)));
  });
});

describe("applySgr", () => {
  test("an empty parameter list is a reset", () => {
    expect(applySgr(style({ bold: true, fg: palette(1) }), "")).toEqual(
      PLAIN_STYLE,
    );
  });

  test("applies every parameter in the list", () => {
    expect(applySgr(PLAIN_STYLE, "1;4;31;47")).toEqual(
      style({ bold: true, underline: true, fg: palette(1), bg: palette(7) }),
    );
  });

  test("keeps attributes the list does not touch", () => {
    expect(applySgr(style({ italic: true }), "32")).toEqual(
      style({ italic: true, fg: palette(2) }),
    );
  });

  test("does not modify the style it is given", () => {
    const before = style({ fg: palette(1) });
    applySgr(before, "0");
    applySgr(before, "1;44");
    expect(before).toEqual(style({ fg: palette(1) }));
    applySgr(PLAIN_STYLE, "1;31");
    expect(PLAIN_STYLE).toEqual(style());
  });
});

describe("sameStyle", () => {
  test("two separately built equal styles are the same", () => {
    expect(
      sameStyle(
        style({ fg: palette(1), bg: { kind: "rgb", r: 1, g: 2, b: 3 } }),
        style({ fg: palette(1), bg: { kind: "rgb", r: 1, g: 2, b: 3 } }),
      ),
    ).toBe(true);
  });

  test.each([
    ["foreground slot", style({ fg: palette(1) }), style({ fg: palette(2) })],
    ["foreground presence", style({ fg: palette(1) }), style()],
    [
      "palette against rgb",
      style({ fg: palette(1) }),
      style({ fg: { kind: "rgb", r: 1, g: 0, b: 0 } }),
    ],
    [
      "rgb channel",
      style({ bg: { kind: "rgb", r: 1, g: 2, b: 3 } }),
      style({ bg: { kind: "rgb", r: 1, g: 2, b: 4 } }),
    ],
    ["bold", style({ bold: true }), style()],
    ["dim", style({ dim: true }), style()],
    ["italic", style({ italic: true }), style()],
    ["underline", style({ underline: true }), style()],
  ])("styles differing in %s are not the same", (_label, a, b) => {
    expect(sameStyle(a, b)).toBe(false);
    expect(sameStyle(b, a)).toBe(false);
  });

  test("a segment compares by its style, not its text", () => {
    expect(sameStyle(run("a", { bold: true }), run("b", { bold: true }))).toBe(
      true,
    );
  });
});

/** Reads `rgb(r g b)`, `rgb(r, g, b)` or `#rrggbb` into channels. */
function channels(css: string): [number, number, number] | null {
  const functional = css.match(
    /^rgb\(\s*(\d+)\s*[ ,]\s*(\d+)\s*[ ,]\s*(\d+)\s*\)$/,
  );
  if (functional) {
    return [
      Number(functional[1]),
      Number(functional[2]),
      Number(functional[3]),
    ];
  }
  const hex = css.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (hex) {
    return [
      Number.parseInt(hex[1] ?? "", 16),
      Number.parseInt(hex[2] ?? "", 16),
      Number.parseInt(hex[3] ?? "", 16),
    ];
  }
  return null;
}

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

function cubeColour(index: number): [number, number, number] {
  const n = index - 16;
  const level = (i: number) => CUBE_LEVELS[i] ?? -1;
  return [
    level(Math.floor(n / 36)),
    level(Math.floor(n / 6) % 6),
    level(n % 6),
  ];
}

describe("ansiCss", () => {
  test.each(Array.from({ length: 16 }, (_, i) => i))(
    "palette slot %i is its theme variable",
    (i) => {
      expect(ansiCss(palette(i))).toBe(`var(--ansi-${i})`);
    },
  );

  test.each([
    [16, [0, 0, 0]],
    [21, [0, 0, 255]],
    [46, [0, 255, 0]],
    [67, [95, 135, 175]],
    [196, [255, 0, 0]],
    [208, [255, 135, 0]],
    [231, [255, 255, 255]],
  ] as const)("cube slot %i is %p", (index, expected) => {
    expect(channels(ansiCss(palette(index)))).toEqual([...expected]);
  });

  test("every cube slot is the standard 6x6x6 colour", () => {
    for (let index = 16; index <= 231; index += 1) {
      expect(channels(ansiCss(palette(index)))).toEqual(cubeColour(index));
    }
  });

  test.each([
    [232, 8],
    [233, 18],
    [244, 128],
    [255, 238],
  ])("grey ramp slot %i is grey %i", (index, value) => {
    expect(channels(ansiCss(palette(index)))).toEqual([value, value, value]);
  });

  test("truecolor is rgb(r g b)", () => {
    expect(ansiCss({ kind: "rgb", r: 12, g: 34, b: 56 })).toBe("rgb(12 34 56)");
  });

  test("truecolor black and white", () => {
    expect(ansiCss({ kind: "rgb", r: 0, g: 0, b: 0 })).toBe("rgb(0 0 0)");
    expect(ansiCss({ kind: "rgb", r: 255, g: 255, b: 255 })).toBe(
      "rgb(255 255 255)",
    );
  });
});
