import { type AnsiSegment, parseAnsi } from "./ansi";

export const LOG_LEVELS = ["error", "warn", "info", "debug"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface LogLine {
  /** 1-based position in the stream since it was opened; survives trimming. */
  number: number;
  /** The line as it arrived, timestamp prefix and escapes included. */
  raw: string;
  /** The line without its timestamp prefix, escapes included. */
  body: string;
  /** `body` with every escape removed: what search and copy see. */
  text: string;
  segments: AnsiSegment[];
  /** Epoch ms from a leading timestamp, else when the line arrived. */
  at: number;
  /** Whether `at` came from the line itself. */
  stamped: boolean;
  level: LogLevel | null;
}

// Docker's `timestamps=1` prefix (RFC 3339, nanoseconds) and the agent's own
// `[agent 2026-…Z]` lines.
const DOCKER_STAMP =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})) /;
const AGENT_STAMP =
  /^\[agent (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\] /;

/** Date.parse keeps milliseconds only; nanosecond fractions are cut to three digits. */
function parseStamp(stamp: string): number | null {
  const trimmed = stamp.replace(/(\.\d{3})\d+/, "$1");
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? null : at;
}

/**
 * A leading timestamp, if the line has one. A Docker prefix is removed from
 * the body (the viewer shows it in its own column); an agent prefix stays,
 * since `[agent …]` is part of what the line says.
 */
export function splitTimestamp(raw: string): {
  at: number | null;
  body: string;
} {
  const docker = DOCKER_STAMP.exec(raw);
  if (docker?.[1]) {
    const at = parseStamp(docker[1]);
    if (at !== null) return { at, body: raw.slice(docker[0].length) };
  }
  const agent = AGENT_STAMP.exec(raw);
  if (agent?.[1]) {
    const at = parseStamp(agent[1]);
    if (at !== null) return { at, body: raw };
  }
  return { at: null, body: raw };
}

const LEVEL_WORDS: [RegExp, LogLevel][] = [
  [/\b(?:ERROR|ERR|FATAL|CRITICAL|PANIC)\b|\bError:/, "error"],
  [/\b(?:WARN|WARNING)\b/, "warn"],
  [/\bINFO\b/, "info"],
  [/\b(?:DEBUG|TRACE)\b/, "debug"],
];

const JSON_LEVEL = /"(?:level|severity|lvl)"\s*:\s*"?([A-Za-z]+|\d+)"?/;

function levelFromName(name: string): LogLevel | null {
  const lower = name.toLowerCase();
  if (
    [
      "error",
      "err",
      "fatal",
      "critical",
      "panic",
      "crit",
      "alert",
      "emerg",
    ].includes(lower)
  ) {
    return "error";
  }
  if (lower === "warn" || lower === "warning") return "warn";
  if (lower === "info" || lower === "notice") return "info";
  if (lower === "debug" || lower === "trace") return "debug";
  // pino's numeric levels.
  const numeric = Number(lower);
  if (Number.isInteger(numeric)) {
    if (numeric >= 50) return "error";
    if (numeric >= 40) return "warn";
    if (numeric >= 30) return "info";
    if (numeric >= 10) return "debug";
  }
  return null;
}

/**
 * The severity a line declares: a JSON `level`/`severity` field, else an
 * upper-case level word (`WARN`, `ERROR`) or `Error:`. Lower-case words in
 * prose ("no errors") never count. Null when the line names none.
 */
export function detectLevel(text: string): LogLevel | null {
  const json = JSON_LEVEL.exec(text);
  if (json?.[1]) {
    const level = levelFromName(json[1]);
    if (level) return level;
  }
  for (const [pattern, level] of LEVEL_WORDS) {
    if (pattern.test(text)) return level;
  }
  return null;
}

export function toLogLine(
  raw: string,
  number: number,
  receivedAt: number,
): LogLine {
  const { at, body } = splitTimestamp(raw);
  const segments = parseAnsi(body);
  const text = segments.map((segment) => segment.text).join("");
  return {
    number,
    raw,
    body,
    text,
    segments,
    at: at ?? receivedAt,
    stamped: at !== null,
    level: detectLevel(text),
  };
}

/** `14:03:07.412` in local time. */
export function clockTime(at: number): string {
  const date = new Date(at);
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

/** What Copy and Download hand out: escape-free bodies, one per line. */
export function linesToText(
  lines: readonly LogLine[],
  withTime = false,
): string {
  return lines
    .map((line) =>
      withTime && line.stamped
        ? `${new Date(line.at).toISOString()} ${line.text}`
        : line.text,
    )
    .join("\n");
}
