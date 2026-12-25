import {
  type IncidentFix,
  incidentFixResponseSchema,
  type QueueIncidentFix,
} from "@repo/schemas";
import type { Collection } from "mongodb";
import { z } from "zod";
import { type AgentConfig, agentConfig, webToken } from "./agent";
import { systemUpdate } from "./incidents";
import type { Incident } from "./model";
import { fireRoutine, routineConfig, routineFireText } from "./routine";

/**
 * Who works on an escalated issue. `local` queues a run on denizlg24.com that
 * the agent runner executes on Forge with our own model; `routine` fires the
 * Claude Code routine. Neither can merge anything.
 */
const FIXES_PATH = "/api/admin/sprints/incident-fixes";
const TIMEOUT_MS = 20_000;
const errorSchema = z.object({ code: z.string().optional() });

/** Unset tries the local model first and the routine when web has none. */
export function fixAgent(
  env: Record<string, string | undefined> = process.env,
): "local" | "routine" | null {
  const choice = env.STATUS_FIX_AGENT?.trim();
  return choice === "local" || choice === "routine" ? choice : null;
}

/** For the settings page. Whether web has a model is only known on queueing. */
export function fixerState(): { on: boolean; detail: string } {
  const choice = fixAgent();
  const local = choice !== "routine" && agentConfig() !== null;
  const routine = choice !== "local" && routineConfig() !== null;
  const names = [...(local ? ["local"] : []), ...(routine ? ["routine"] : [])];
  return {
    on: names.length > 0,
    detail: names.join(", then ") || "STATUS_FIX_AGENT",
  };
}

async function request(
  config: AgentConfig,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(`${config.web}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${await webToken(config)}`,
      "content-type": "application/json",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

/** Null when web has no local model configured. Queueing twice is harmless. */
async function queueLocalFix(
  config: AgentConfig,
  input: QueueIncidentFix,
): Promise<IncidentFix | null> {
  const response = await request(config, FIXES_PATH, {
    method: "POST",
    body: JSON.stringify({
      ...input,
      // An automatic title names every service of a wide outage.
      title: input.title.slice(0, 200),
    }),
  });
  if (response.ok) {
    return incidentFixResponseSchema.parse(await response.json()).fix;
  }
  // A web without the route: nothing was queued, so the routine may take it.
  if (response.status === 404 || response.status === 405) return null;
  const error = errorSchema.safeParse(await response.json().catch(() => null));
  if (error.success && error.data.code === "NOT_CONFIGURED") return null;
  throw new Error(`denizlg24.com refused the fix (HTTP ${response.status})`);
}

export interface StartedFixer {
  text: string;
  fix?: NonNullable<Incident["fix"]>;
}

/**
 * Null when nothing is configured to take the issue. A local fix that failed
 * to queue does not fall back: the request may have landed, and two agents on
 * one issue is worse than none.
 */
export async function startFixer(
  input: QueueIncidentFix,
): Promise<StartedFixer | null> {
  const choice = fixAgent();
  const web = agentConfig();
  if (choice !== "routine" && web) {
    try {
      const fix = await queueLocalFix(web, input);
      if (fix) {
        return {
          text: `Local fix queued: ${sprintUrl(web, fix)}`,
          fix: storedFix(fix),
        };
      }
    } catch (error) {
      return { text: `Local fix not queued (${reason(error)}).` };
    }
  }
  if (choice === "local" || !routineConfig()) return null;
  return fireRoutine(routineFireText(input.issueUrl, input.incidentId))
    .then((session) => ({ text: `Repository agent started: ${session}` }))
    .catch((error: unknown) => ({
      text: `Repository agent not started (${reason(error)}); the daily sweep will pick the issue up.`,
    }));
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}

function sprintUrl(config: AgentConfig, fix: IncidentFix): string {
  return `${config.web}/admin/dashboard/sprints/${fix.sprintId}`;
}

function storedFix(fix: IncidentFix): NonNullable<Incident["fix"]> {
  return {
    sprintId: fix.sprintId,
    state: fix.state,
    prUrl: fix.prUrl ?? null,
  };
}

function finishedText(fix: IncidentFix, url: string): string {
  if (fix.state === "cancelled") return `Local fix cancelled: ${url}`;
  if (fix.state === "failed") {
    const detail = fix.failure
      ? `${fix.failure.code}: ${fix.failure.message.slice(0, 500)}`
      : "no reason given";
    return `Local fix failed (${detail}): ${url}`;
  }
  const outcome =
    fix.outcome === "could-not-reproduce"
      ? "could not reproduce the failure"
      : fix.outcome === "fixed"
        ? "reports a fix"
        : "found no fix";
  const pull = fix.prUrl
    ? `Draft pull request, not merged: ${fix.prUrl}`
    : "No pull request.";
  return [
    `Local fix run ${outcome}. ${pull}`,
    ...(fix.summary ? [fix.summary.slice(0, 1_500)] : []),
    url,
  ].join("\n");
}

/**
 * Brings unfinished local fixes up to date, so how one ended is on the
 * incident even after it resolved. Web holds no credential for this page,
 * hence a poll. Throws at the end with whatever could not be read.
 */
export async function pollFixes(
  config: AgentConfig,
  incidents: Pick<Collection<Incident>, "find" | "updateOne">,
  at: string,
): Promise<void> {
  const open = await incidents
    .find({ "fix.state": { $in: ["queued", "running"] } })
    .toArray();
  const failures: string[] = [];
  for (const incident of open) {
    const stored = incident.fix;
    if (!stored) continue;
    try {
      const response = await request(
        config,
        `${FIXES_PATH}?incidentId=${encodeURIComponent(incident._id)}`,
      );
      if (!response.ok && response.status !== 404) {
        throw new Error(`HTTP ${response.status}`);
      }
      const fix =
        response.status === 404
          ? null
          : incidentFixResponseSchema.parse(await response.json()).fix;
      if (fix?.state === stored.state) continue;
      const live = fix?.state === "queued" || fix?.state === "running";
      await incidents.updateOne(
        { _id: incident._id, "fix.state": stored.state },
        {
          $set: {
            fix: fix ? storedFix(fix) : { ...stored, state: "gone" },
          },
          ...(live
            ? {}
            : {
                $push: {
                  updates: systemUpdate(
                    incident.updates.at(-1)?.state ?? "identified",
                    "private",
                    fix
                      ? finishedText(fix, sprintUrl(config, fix))
                      : "The local fix run was deleted before it finished.",
                    at,
                  ),
                },
              }),
        },
      );
    } catch (error) {
      failures.push(`${incident._id}: ${reason(error)}`);
    }
  }
  if (failures.length > 0) throw new Error(failures.join("; "));
}
