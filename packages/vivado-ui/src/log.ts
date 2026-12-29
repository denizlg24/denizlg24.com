import type { VivadoMessageSeverity } from "@repo/schemas/cloud";

/** Vivado writes tens of megabytes; the page keeps the end of it. */
export const LOG_LINE_LIMIT = 20_000;

export interface LogLine {
  /** Counted from the first line read, not from the start of the log. */
  number: number;
  text: string;
  severity: VivadoMessageSeverity | null;
}

export interface LogState {
  lines: LogLine[];
  /** The last line, still without its newline. */
  partial: string;
  /** Lines dropped off the front to stay under the limit. */
  dropped: number;
  /** The first read began after the start of the log. */
  truncated: boolean;
  /** Longest line seen, in characters: it never shrinks, so the view does not jump. */
  width: number;
}

export const EMPTY_LOG: LogState = {
  lines: [],
  partial: "",
  dropped: 0,
  truncated: false,
  width: 0,
};

/** Vivado's `ERROR: [Synth 8-439]` and xsim's `Error: …` / `Fatal: …`. */
export function lineSeverity(text: string): VivadoMessageSeverity | null {
  const match = text.match(
    /^\s*(CRITICAL WARNING|ERROR|WARNING|INFO|FATAL_ERROR|Error|Fatal|Warning|Info|Note)\s*:/,
  );
  switch (match?.[1]) {
    case "ERROR":
    case "Error":
    case "FATAL_ERROR":
    case "Fatal":
      return "error";
    case "CRITICAL WARNING":
      return "critical";
    case "WARNING":
    case "Warning":
      return "warning";
    case "INFO":
    case "Info":
    case "Note":
      return "info";
    default:
      return null;
  }
}

const ESCAPE = String.fromCharCode(27);
const ANSI = new RegExp(`${ESCAPE}\\[[0-9;?]*[A-Za-z]`, "g");

/** Drops colour codes and what a bare carriage return overwrote. */
function clean(raw: string): string {
  let text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
  if (text.includes("\r")) text = text.slice(text.lastIndexOf("\r") + 1);
  if (text.includes(ESCAPE)) text = text.replace(ANSI, "");
  return text.replaceAll("\t", "    ");
}

export function appendLog(
  state: LogState,
  page: { data: string; truncated: boolean },
  limit = LOG_LINE_LIMIT,
): LogState {
  if (!page.data && !page.truncated) return state;
  const pieces = (state.partial + page.data).split("\n");
  const partial = pieces.pop() ?? "";
  const first = state.dropped + state.lines.length + 1;
  let width = state.width;
  const added = pieces.map((piece, index) => {
    const text = clean(piece);
    width = Math.max(width, text.length);
    return { number: first + index, text, severity: lineSeverity(text) };
  });
  const all = [...state.lines, ...added];
  const excess = Math.max(0, all.length - limit);
  return {
    lines: excess > 0 ? all.slice(excess) : all,
    partial,
    dropped: state.dropped + excess,
    truncated: state.truncated || page.truncated,
    width,
  };
}

/** The kept lines plus the one still being written. */
export function visibleLines(state: LogState): LogLine[] {
  if (!state.partial) return state.lines;
  const text = clean(state.partial);
  return [
    ...state.lines,
    {
      number: state.dropped + state.lines.length + 1,
      text,
      severity: lineSeverity(text),
    },
  ];
}

export function textLines(text: string): LogLine[] {
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  return body.split("\n").map((raw, index) => ({
    number: index + 1,
    text: clean(raw),
    severity: null,
  }));
}

export const LOG_LEVELS = ["all", "warning", "critical", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const RANK: Record<VivadoMessageSeverity, number> = {
  info: 0,
  warning: 1,
  critical: 2,
  error: 3,
};

/** `level` is a floor: `critical` keeps critical warnings and errors. */
export function filterLines(
  lines: readonly LogLine[],
  { query, level }: { query: string; level: LogLevel },
): readonly LogLine[] {
  const needle = query.trim().toLowerCase();
  if (!needle && level === "all") return lines;
  const floor = level === "all" ? -1 : RANK[level];
  return lines.filter(
    (line) =>
      (floor < 0 || (line.severity !== null && RANK[line.severity] >= floor)) &&
      (!needle || line.text.toLowerCase().includes(needle)),
  );
}
