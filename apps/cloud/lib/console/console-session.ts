import { errorMessage, isApiError } from "@repo/cloud-ui/api-error";
import {
  EXEC_CLOSE,
  execColsSchema,
  execCommandSchema,
  execRowsSchema,
} from "@repo/schemas/cloud";

/** Why a console socket closed, in a few words. */
export function closeReason(code: number, reason = ""): string {
  switch (code) {
    case 1000:
      return reason || "Closed";
    case 1001:
      return "Server went away";
    case 1006:
      return "Connection lost";
    case 1011:
      return reason || "Server error";
    case EXEC_CLOSE.forbidden:
      return "Refused";
    case EXEC_CLOSE.notFound:
      return "Container gone";
    case EXEC_CLOSE.busy:
      return "Session limit reached";
    case EXEC_CLOSE.idle:
      return "Idle timeout";
    case EXEC_CLOSE.lifetime:
      return "Session time limit";
    case EXEC_CLOSE.backpressure:
      return "Output too fast; dropped";
    default:
      return reason || `Closed (${code})`;
  }
}

/** Whether reconnecting straight away can work, or the owner must change something first. */
export function canRetry(code: number): boolean {
  return code !== EXEC_CLOSE.forbidden && code !== EXEC_CLOSE.notFound;
}

export type CommandParse =
  | { ok: true; argv: string[] }
  | { ok: false; error: string };

/**
 * Splits a command line into argv the way a POSIX shell would for plain
 * words: whitespace separates, single quotes are literal, double quotes allow
 * `\"` and `\\`, a backslash outside quotes escapes the next character. No
 * expansion of any kind. The result must satisfy the API's exec command
 * schema (1–32 args, each 1–1024 chars).
 */
export function parseCommand(input: string): CommandParse {
  const argv: string[] = [];
  let current = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index] ?? "";
    if (quote === "'") {
      if (char === "'") quote = null;
      else current += char;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      else if (
        char === "\\" &&
        (input[index + 1] === '"' || input[index + 1] === "\\")
      ) {
        current += input[index + 1];
        index += 1;
      } else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
    } else if (char === "\\") {
      const next = input[index + 1];
      if (next === undefined) return { ok: false, error: "Trailing backslash" };
      current += next;
      inWord = true;
      index += 1;
    } else if (/\s/.test(char)) {
      if (inWord) argv.push(current);
      current = "";
      inWord = false;
    } else {
      current += char;
      inWord = true;
    }
  }
  if (quote) return { ok: false, error: "Unclosed quote" };
  if (inWord) argv.push(current);
  if (argv.length === 0) return { ok: false, error: "Empty command" };
  const parsed = execCommandSchema.safeParse(argv);
  if (!parsed.success) {
    if (argv.length > 32) return { ok: false, error: "At most 32 arguments" };
    if (argv.some((arg) => arg.length === 0))
      return { ok: false, error: "Empty argument" };
    return { ok: false, error: "Argument too long" };
  }
  return { ok: true, argv: parsed.data };
}

/**
 * A terminal size the exec API accepts, or null when the measured one is
 * outside its bounds (a collapsed or hidden terminal).
 */
export function execSize(
  cols: number,
  rows: number,
): { cols: number; rows: number } | null {
  const c = execColsSchema.safeParse(cols);
  const r = execRowsSchema.safeParse(rows);
  return c.success && r.success ? { cols: c.data, rows: r.data } : null;
}

const RUNTIME_ERRORS: Record<string, string> = {
  DEPLOYMENT_NOT_FOUND: "Not a deployment of this site",
  NO_RUNNING_CONTAINER: "No running container",
  SITE_NOT_FOUND: "Site not found",
  TOO_MANY_TICKETS: "Too many pending sessions; wait a moment",
  DEPLOY_AGENT_UNAVAILABLE: "Deploy agent unreachable",
  DEPLOY_AGENT_NOT_CONFIGURED: "No deploy agent on this host",
  ORIGIN_FORBIDDEN: "Origin refused",
};

/**
 * A runtime request's failure (console ticket, runtime or build log) in a few
 * words: known API codes get a fixed phrase, anything else its own message.
 */
export function runtimeErrorMessage(error: unknown): string {
  if (isApiError(error)) {
    const known = RUNTIME_ERRORS[error.code];
    if (known) return known;
  }
  return errorMessage(error);
}
