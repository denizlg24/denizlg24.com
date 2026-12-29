import type {
  VivadoMessage,
  VivadoMessageSeverity,
  VivadoStage,
} from "@repo/schemas/cloud";

const MESSAGE =
  /^(ERROR|CRITICAL WARNING|WARNING|INFO):\s*(?:\[([^\]]+)\]\s*)?([\s\S]*)$/;
const SIM_FAILURE = /^(?:Fatal|Error|Failure|FATAL_ERROR):\s*(.*)$/;
/** A file has an extension; `data[15:8]` is part of the sentence. */
const LOCATION = /^\[([^[\]]+\.[A-Za-z]\w*):(\d+)\]$/;
const SEVERITIES: Record<string, VivadoMessageSeverity> = {
  ERROR: "error",
  "CRITICAL WARNING": "critical",
  WARNING: "warning",
  INFO: "info",
};

const STAGE_COMMAND =
  /^Command: (synth_design|opt_design|power_opt_design|place_design|phys_opt_design|route_design|write_bitstream)\b/;
const STAGE_DONE =
  /^(synth_design|opt_design|power_opt_design|place_design|phys_opt_design|route_design|write_bitstream) completed successfully/;
const STAGE_FAILED =
  /^(synth_design|opt_design|power_opt_design|place_design|phys_opt_design|route_design|write_bitstream) failed/;
const STAGE_MARK = /^::stage (begin|end|fail) ([\w-]+)$/;

/** Past this many distinct messages only the counts keep growing. */
const MAX_DISTINCT = 5_000;
/** Kept free for errors: a testbench can print a new one every cycle. */
const MAX_ERRORS = 10_000;
const MAX_STAGES = 500;
const MAX_LINE = 4_000;

/** The job's copy of the project is mounted here. */
const WORK_PREFIX = /^\/work\//;

export function parseMessage(
  line: string,
): Omit<VivadoMessage, "count"> | null {
  const match = MESSAGE.exec(line);
  if (!match) {
    const failure = SIM_FAILURE.exec(line);
    return failure
      ? {
          severity: "error",
          id: null,
          text: (failure[1] ?? "").trim(),
          file: null,
          line: null,
        }
      : null;
  }
  const severity = SEVERITIES[match[1] ?? ""];
  if (!severity) return null;
  const body = (match[3] ?? "").trim();
  const bracket = body.lastIndexOf("[");
  const location = bracket < 0 ? null : LOCATION.exec(body.slice(bracket));
  return {
    severity,
    id: match[2] ?? null,
    text: (location ? body.slice(0, bracket) : body).trim(),
    file: location?.[1]?.replace(WORK_PREFIX, "") ?? null,
    line: location ? Number(location[2]) || null : null,
  };
}

/** Reads a growing log and keeps what the job page shows of it. */
export class LogReader {
  readonly counts: Record<VivadoMessageSeverity, number> = {
    error: 0,
    critical: 0,
    warning: 0,
    info: 0,
  };
  readonly stages: VivadoStage[] = [];
  private readonly distinct = new Map<string, VivadoMessage>();
  private readonly decoder = new TextDecoder();
  private pending = "";

  constructor(private readonly now: () => Date = () => new Date()) {}

  get messages(): VivadoMessage[] {
    return [...this.distinct.values()];
  }

  /** True when a stage finished, which is when new reports appear. */
  push(chunk: Uint8Array): boolean {
    this.pending += this.decoder.decode(chunk, { stream: true });
    const lines = this.pending.split("\n");
    this.pending = lines.pop() ?? "";
    if (this.pending.length > MAX_LINE) this.pending = "";
    let finished = false;
    for (const line of lines) finished = this.line(line) || finished;
    return finished;
  }

  /** Closes whatever stage is still open. */
  end(succeeded: boolean): void {
    if (this.pending) this.line(this.pending);
    this.pending = "";
    for (const stage of this.stages) {
      if (stage.status !== "running") continue;
      stage.status = succeeded ? "done" : "failed";
      stage.finishedAt = this.now().toISOString();
    }
  }

  private line(raw: string): boolean {
    const line = raw.replace(/\r$/, "").slice(0, MAX_LINE);
    const mark = STAGE_MARK.exec(line);
    if (mark?.[2]) {
      if (mark[1] === "begin") this.begin(mark[2]);
      else return this.finish(mark[2], mark[1] === "end");
      return false;
    }
    const command = STAGE_COMMAND.exec(line)?.[1];
    if (command) {
      this.begin(command);
      return false;
    }
    const done = STAGE_DONE.exec(line)?.[1];
    if (done) return this.finish(done, true);
    const failed = STAGE_FAILED.exec(line)?.[1];
    if (failed) return this.finish(failed, false);

    const message = parseMessage(line);
    if (message) this.add(message);
    return false;
  }

  private begin(id: string): void {
    if (this.stages.length >= MAX_STAGES) return;
    this.stages.push({
      id,
      status: "running",
      startedAt: this.now().toISOString(),
      finishedAt: null,
    });
  }

  private finish(id: string, succeeded: boolean): boolean {
    const stage = this.stages.findLast(
      (candidate) => candidate.id === id && candidate.status === "running",
    );
    if (!stage) return false;
    stage.status = succeeded ? "done" : "failed";
    stage.finishedAt = this.now().toISOString();
    return true;
  }

  private add(message: Omit<VivadoMessage, "count">): void {
    this.counts[message.severity] += 1;
    const key = JSON.stringify(message);
    const seen = this.distinct.get(key);
    if (seen) {
      seen.count += 1;
      return;
    }
    // Progress chatter must not crowd out the errors that follow it.
    const room = message.severity === "error" ? MAX_ERRORS : MAX_DISTINCT;
    if (this.distinct.size >= room) return;
    this.distinct.set(key, { ...message, count: 1 });
  }
}
