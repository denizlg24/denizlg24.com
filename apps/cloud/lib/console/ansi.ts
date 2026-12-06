/** A colour an SGR sequence names: one of the 256 palette slots, or 24-bit. */
export type AnsiColor =
  | { kind: "palette"; index: number }
  | { kind: "rgb"; r: number; g: number; b: number };

export interface AnsiStyle {
  fg: AnsiColor | null;
  bg: AnsiColor | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
}

export interface AnsiSegment extends AnsiStyle {
  text: string;
}

export const PLAIN_STYLE: AnsiStyle = {
  fg: null,
  bg: null,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
};

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
// CSI (`ESC [ params final`), OSC (`ESC ] … BEL|ST`) and two-byte escapes,
// whose second byte is anything in 0x30–0x7E (Fp such as ESC 7, Fe, Fs).
const ESCAPE = new RegExp(
  `${ESC}(?:\\[([0-9;:?]*)([@-~])|\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|[0-~])`,
  "g",
);

function byte(value: number | undefined): number | null {
  return value !== undefined &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 255
    ? value
    : null;
}

/**
 * Reads an extended colour starting after a 38/48: `5;n` or `2;r;g;b`.
 * Returns the colour (null when malformed) and how many params it consumed.
 */
function extendedColor(
  params: readonly number[],
  start: number,
): { color: AnsiColor | null; used: number } {
  const mode = params[start];
  if (mode === 5) {
    const index = byte(params[start + 1]);
    return {
      color: index === null ? null : { kind: "palette", index },
      used: 2,
    };
  }
  if (mode === 2) {
    const r = byte(params[start + 1]);
    const g = byte(params[start + 2]);
    const b = byte(params[start + 3]);
    return {
      color:
        r === null || g === null || b === null
          ? null
          : { kind: "rgb", r, g, b },
      used: 4,
    };
  }
  return { color: null, used: 1 };
}

/** Applies one SGR parameter list to a style. An empty list is a reset. */
export function applySgr(style: AnsiStyle, raw: string): AnsiStyle {
  const params =
    raw === ""
      ? [0]
      : raw.split(/[;:]/).map((part) => (part === "" ? 0 : Number(part)));
  let next = { ...style };
  for (let index = 0; index < params.length; index += 1) {
    const code = params[index] ?? 0;
    if (code === 0) next = { ...PLAIN_STYLE };
    else if (code === 1) next.bold = true;
    else if (code === 2) next.dim = true;
    else if (code === 3) next.italic = true;
    else if (code === 4) next.underline = true;
    else if (code === 22) {
      next.bold = false;
      next.dim = false;
    } else if (code === 23) next.italic = false;
    else if (code === 24) next.underline = false;
    else if (code >= 30 && code <= 37)
      next.fg = { kind: "palette", index: code - 30 };
    else if (code === 39) next.fg = null;
    else if (code >= 40 && code <= 47)
      next.bg = { kind: "palette", index: code - 40 };
    else if (code === 49) next.bg = null;
    else if (code >= 90 && code <= 97)
      next.fg = { kind: "palette", index: code - 90 + 8 };
    else if (code >= 100 && code <= 107)
      next.bg = { kind: "palette", index: code - 100 + 8 };
    else if (code === 38 || code === 48) {
      const { color, used } = extendedColor(params, index + 1);
      if (color) {
        if (code === 38) next.fg = color;
        else next.bg = color;
      }
      index += used;
    }
  }
  return next;
}

/**
 * What a terminal would leave on screen for a line that rewrites itself with
 * carriage returns: the text after the last `\r` that has any.
 */
function lastCarriageFrame(line: string): string {
  if (!line.includes("\r")) return line;
  const frames = line.split("\r");
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const frame = frames[index];
    if (frame !== undefined && frame !== "") return frame;
  }
  return "";
}

/**
 * Splits one line into styled runs. SGR sequences set the style; every other
 * escape (cursor moves, erase, OSC titles) is dropped. Adjacent runs of the
 * same style are merged, empty runs never emitted. `initial` carries a style
 * over from a previous line.
 */
export function parseAnsi(
  line: string,
  initial: AnsiStyle = PLAIN_STYLE,
): AnsiSegment[] {
  const input = lastCarriageFrame(line);
  const segments: AnsiSegment[] = [];
  let style = initial;
  let cursor = 0;
  const push = (text: string) => {
    if (text === "") return;
    const last = segments.at(-1);
    if (last && sameStyle(last, style)) last.text += text;
    else segments.push({ ...style, text });
  };
  for (const match of input.matchAll(ESCAPE)) {
    push(input.slice(cursor, match.index));
    cursor = match.index + match[0].length;
    if (match[2] === "m") style = applySgr(style, match[1] ?? "");
  }
  push(input.slice(cursor));
  return segments;
}

/** The text a line shows, every escape removed. */
export function stripAnsi(line: string): string {
  return parseAnsi(line)
    .map((segment) => segment.text)
    .join("");
}

function sameColor(a: AnsiColor | null, b: AnsiColor | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === "palette" && b.kind === "palette") return a.index === b.index;
  if (a.kind === "rgb" && b.kind === "rgb") {
    return a.r === b.r && a.g === b.g && a.b === b.b;
  }
  return false;
}

export function sameStyle(a: AnsiStyle, b: AnsiStyle): boolean {
  return (
    sameColor(a.fg, b.fg) &&
    sameColor(a.bg, b.bg) &&
    a.bold === b.bold &&
    a.dim === b.dim &&
    a.italic === b.italic &&
    a.underline === b.underline
  );
}

const CUBE = [0, 95, 135, 175, 215, 255];

/**
 * A CSS colour for any AnsiColor. Slots 0–15 are theme variables
 * (`--ansi-0` … `--ansi-15`) so logs follow light and dark; the 6×6×6 cube
 * and the grey ramp are fixed, as in every terminal.
 */
export function ansiCss(color: AnsiColor): string {
  if (color.kind === "rgb") return `rgb(${color.r} ${color.g} ${color.b})`;
  const { index } = color;
  if (index < 16) return `var(--ansi-${index})`;
  if (index < 232) {
    const offset = index - 16;
    const r = CUBE[Math.floor(offset / 36)] ?? 0;
    const g = CUBE[Math.floor(offset / 6) % 6] ?? 0;
    const b = CUBE[offset % 6] ?? 0;
    return `rgb(${r} ${g} ${b})`;
  }
  const grey = 8 + (index - 232) * 10;
  return `rgb(${grey} ${grey} ${grey})`;
}
