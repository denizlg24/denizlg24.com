import { createHash, randomBytes } from "node:crypto";
import {
  GITHUB_ISSUE_URL,
  INCIDENT_FIX_BRANCH_PREFIX,
  INCIDENT_FIX_TIMEOUT_MINUTES,
  type IncidentFix,
  type IncidentFixState,
  type QueueIncidentFix,
  type RunConfig,
  type SprintSlotStatus,
} from "@repo/schemas";
import { incidentFixTask } from "@repo/utils/sprints";
import { Types } from "mongoose";
import { connectDB } from "@/lib/mongodb";
import { CodingRunModel } from "@/models/CodingRun";
import { SprintModel } from "@/models/Sprint";
import { SprintSlotModel } from "@/models/SprintSlot";
import { storedRunResult } from "./serialize";
import { SprintError } from "./service";

const STATE: Record<SprintSlotStatus, IncidentFixState> = {
  scheduled: "queued",
  waiting: "queued",
  queued: "running",
  running: "running",
  succeeded: "succeeded",
  failed: "failed",
  skipped: "failed",
  cancelled: "cancelled",
};

/**
 * The sprint and its one slot share an id derived from the incident, so
 * queueing it twice, even at once, lands on the same two documents.
 */
function fixId(incidentId: string): Types.ObjectId {
  return new Types.ObjectId(
    createHash("sha256")
      .update(`incident-fix:${incidentId}`)
      .digest("hex")
      .slice(0, 24),
  );
}

function fixModel(): string {
  const model = process.env.INCIDENT_FIX_MODEL?.trim();
  if (!model || !process.env.AGENT_RUNNER_CLIENT_ID?.trim()) {
    throw new SprintError(
      503,
      "NOT_CONFIGURED",
      "Local incident fixes are not configured",
    );
  }
  return model;
}

export async function queueIncidentFix(
  input: QueueIncidentFix,
  now = new Date(),
): Promise<IncidentFix> {
  const model = fixModel();
  const [, repo, number] = GITHUB_ISSUE_URL.exec(input.issueUrl) ?? [];
  if (!repo || !number) {
    throw new SprintError(400, "INVALID_INPUT", "Expected a GitHub issue URL");
  }
  const config: RunConfig = {
    harness: "claude-code",
    model,
    effort: "medium",
    permissionMode: "bypassPermissions",
    credential: "local",
    instructions: "",
    timeoutMinutes: INCIDENT_FIX_TIMEOUT_MINUTES,
  };
  const title = input.title.replace(/\s+/g, " ");
  await connectDB();
  const _id = fixId(input.incidentId);
  await SprintModel.updateOne(
    { _id },
    {
      $setOnInsert: {
        title: `Incident #${number}: ${title}`.slice(0, 200),
        goal: `Fix the incident escalated in ${input.issueUrl}.`,
        repo,
        baseBranch: "main",
        branch: `${INCIDENT_FIX_BRANCH_PREFIX}issue-${number}`,
        defaults: config,
        incident: {
          id: input.incidentId,
          issueUrl: input.issueUrl,
          issueNumber: Number(number),
        },
        status: "active",
        timeZone: "UTC",
        branchLocked: false,
      },
    },
    { upsert: true },
  );
  await SprintSlotModel.updateOne(
    { _id },
    {
      $setOnInsert: {
        sprintId: _id,
        at: now,
        kind: "incident-fix",
        title: `Fix incident #${number}`,
        task: incidentFixTask({
          issueUrl: input.issueUrl,
          incidentId: input.incidentId,
          title,
          report: input.report,
          nonce: randomBytes(8).toString("hex"),
        }),
        config,
        dependsOn: [],
        onUpstreamRunning: { waitMinutes: 0 },
        status: "scheduled",
        order: 0,
      },
    },
    { upsert: true },
  );
  return getIncidentFix(input.incidentId);
}

export async function getIncidentFix(incidentId: string): Promise<IncidentFix> {
  await connectDB();
  const slot = await SprintSlotModel.findById(fixId(incidentId)).lean();
  if (!slot) {
    throw new SprintError(404, "NOT_FOUND", "No fix for this incident");
  }
  const run = slot.lastRunId
    ? await CodingRunModel.findById(slot.lastRunId)
        .select("result prUrl failure")
        .lean()
    : null;
  const state = STATE[slot.status];
  const result = storedRunResult(run?.result);
  return {
    sprintId: slot.sprintId.toString(),
    state,
    ...(run ? { runId: run._id.toString() } : {}),
    ...(state === "succeeded" && result?.kind === "incident-fix"
      ? { outcome: result.outcome, summary: result.summary }
      : {}),
    ...(run?.prUrl ? { prUrl: run.prUrl } : {}),
    ...(state === "failed" && run?.failure
      ? { failure: { code: run.failure.code, message: run.failure.message } }
      : {}),
  };
}
