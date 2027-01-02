import type { HostJobProgress, HostJobProgressRule } from "@repo/schemas/cloud";

const MAX_LINE = 4_000;
// Bounded: trying every start of a long run of digits takes its length squared.
const NUMBER = "(\\d{1,15}(?:\\.\\d{1,15})?)";
/** `::progress 12/32 rounding layer 12`, from any job without a rule. */
const MARK = new RegExp(`^::progress ${NUMBER}/${NUMBER}(?: (.*))?$`);
/** Further off, an estimate means nothing, and in the end is no date at all. */
const MAX_LEFT_MS = 365 * 86_400_000;
// Built from the code points: escape sequences of colours and cursor moves.
const ESCAPES = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`,
  "g",
);

interface Reading {
  done: number;
  total: number;
  label: string | null;
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Reads one line of a log; null when it reports nothing. */
export function progressReader(
  rule: HostJobProgressRule | null,
): (line: string) => Reading | null {
  const reading = (
    done: string | undefined,
    total: string | number | null | undefined,
    label: string | null,
  ): Reading | null => {
    const read = { done: Number(done), total: Number(total ?? 0), label };
    return Number.isFinite(read.done) && read.total > 0
      ? { ...read, done: Math.min(read.done, read.total) }
      : null;
  };
  let template: RegExp | null = null;
  let totalFirst = false;
  if (rule) {
    totalFirst =
      rule.template.includes("{total}") &&
      rule.template.indexOf("{total}") < rule.template.indexOf("{done}");
    template = new RegExp(
      rule.template
        .split(/\{(?:done|total)\}/)
        .map(escape)
        .join(NUMBER),
    );
  }
  return (line) => {
    const mark = MARK.exec(line);
    if (mark) return reading(mark[1], mark[2], mark[3]?.slice(0, 200) ?? null);
    const match = template?.exec(line);
    if (!match || !rule) return null;
    const done = totalFirst ? match[2] : match[1];
    const total = totalFirst ? match[1] : match[2];
    return reading(done, total ?? rule.total, null);
  };
}

/** Follows a growing log and keeps the last progress it reported. */
export class ProgressTracker {
  current: HostJobProgress | null = null;
  private first: { done: number; at: number } | null = null;
  private pending = "";
  private readonly decoder = new TextDecoder();
  private read: ReturnType<typeof progressReader>;

  constructor(
    rule: HostJobProgressRule | null,
    private readonly now: () => number = Date.now,
  ) {
    this.read = progressReader(rule);
  }

  /**
   * `replayed` output was written before this process looked, so its times are
   * unknown and it says nothing about the pace.
   */
  push(chunk: Uint8Array, replayed = false): void {
    this.pending += this.decoder.decode(chunk, { stream: true });
    // Progress bars end their lines with a carriage return alone.
    const lines = this.pending.split(/[\r\n]/);
    this.pending = lines.pop() ?? "";
    if (this.pending.length > MAX_LINE) this.pending = "";
    for (const line of lines) {
      const reading = this.read(
        line.slice(0, MAX_LINE).replace(ESCAPES, "").trimEnd(),
      );
      if (reading) this.report(reading, replayed);
    }
  }

  private report(reading: Reading, replayed: boolean): void {
    const at = this.now();
    if (replayed) this.first = null;
    // A new count starts again from the bottom.
    else if (!this.first || reading.done < (this.current?.done ?? 0)) {
      this.first = { done: reading.done, at };
    }
    const gained = this.first ? reading.done - this.first.done : 0;
    const leftMs = this.first
      ? ((at - this.first.at) / gained) * (reading.total - reading.done)
      : 0;
    this.current = {
      ...reading,
      at: new Date(at).toISOString(),
      etaAt:
        gained > 0 && leftMs < MAX_LEFT_MS
          ? new Date(at + leftMs).toISOString()
          : null,
    };
  }
}
