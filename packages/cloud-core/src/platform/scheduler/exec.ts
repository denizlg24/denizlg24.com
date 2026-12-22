import {
  formatResourceId,
  type ParsedResourceId,
  SCHEDULER_EXEC_OUTPUT_LIMIT_BYTES,
  type SchedulerExecResponse,
} from "@repo/schemas/platform";

import type { Database } from "../../db";
import { AuthenticationError } from "../../errors";
import { recordActivity } from "../activity";
import type { ExecBinding } from "./resolve";
import type { SingleUseTicketStore } from "./tickets";

export interface ExecRunInput {
  containerId: string;
  deploymentId: string;
  command: string[];
  timeoutMs: number;
}

export interface ExecRunResult {
  /** Null when the process was killed at its deadline. */
  exitCode: number | null;
  /** A pty carries one stream, so stdout and stderr arrive merged. */
  output: string;
  timedOut: boolean;
}

/** Runs a command to completion in a container; the API backs it with the deploy agent. */
export interface ExecRunner {
  run(input: ExecRunInput): Promise<ExecRunResult>;
}

/** Cuts to at most `maxBytes` of UTF-8 without splitting a character. */
export function truncateUtf8(
  text: string,
  maxBytes: number = SCHEDULER_EXEC_OUTPUT_LIMIT_BYTES,
): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.byteLength <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString("utf8");
}

export interface ExecJobOutcome {
  /** 200 on exit 0, 500 on a non-zero exit, 504 at the deadline. */
  status: 200 | 500 | 504;
  body: SchedulerExecResponse;
}

export interface ExecJobDeps {
  db: Database;
  tickets: SingleUseTicketStore<ExecBinding>;
  runner: ExecRunner;
}

/**
 * The ticket is the only credential: single use, bound to this job and to the
 * container and argv `resolve` chose, so nothing on the wire can redirect it.
 */
export async function execJobRun(
  deps: ExecJobDeps,
  ticket: string | null,
  id: ParsedResourceId,
): Promise<ExecJobOutcome> {
  const binding = ticket ? deps.tickets.consume(ticket) : null;
  if (!binding || binding.resourceId !== formatResourceId(id)) {
    throw new AuthenticationError(
      "Invalid, expired or already used exec ticket",
      "EXEC_TICKET_INVALID",
    );
  }
  await recordActivity(deps.db, {
    caller: "system",
    action: "Deniz.Scheduler/jobs/exec",
    resourceId: binding.resourceId,
    group: id.group,
    beforeEtag: null,
    afterEtag: null,
    operationId: null,
  });
  const result = await deps.runner.run({
    containerId: binding.containerId,
    deploymentId: binding.deploymentId,
    command: binding.command,
    timeoutMs: binding.timeoutMs,
  });
  const body: SchedulerExecResponse = {
    exitCode: result.exitCode,
    stdout: truncateUtf8(result.output),
    stderr: "",
  };
  if (result.timedOut) return { status: 504, body };
  return { status: result.exitCode === 0 ? 200 : 500, body };
}
