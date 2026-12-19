import type {
  CodingRun,
  CodingRunStatus,
  CodingRunSummary,
  CodingRunTerminalPage,
  SprintDetail,
  SprintListItem,
  SprintSlot,
  TerminalInputEvent,
} from "@repo/schemas";
import { useEffect, useRef, useState } from "react";
import { getAccessToken, NotSignedInError } from "./auth/session";
import { ADMIN_API_BASE_URL, platformFetch, SITE_ORIGIN } from "./platform";
import type { Agent, SprintRef } from "./types";

const WEEK_MS = 7 * 24 * 60 * 60_000;
const LIVE_SYNC_MS = 5_000;
const IDLE_SYNC_MS = 30_000;
export const SPRINT_PREFIX = "sprint:";
export const isSprintId = (id: string) => id.startsWith(SPRINT_PREFIX);
// Local rather than `isLiveCodingRunStatus`: a runtime import of the schemas
// barrel would bundle every schema in the monorepo.
const isLiveCodingRunStatus = (status: CodingRunStatus) =>
  status === "queued" || status === "running";
export const sprintRunUrl = (runId: string) =>
  `${SITE_ORIGIN}/admin/dashboard/sprints/runs/${runId}`;

export class SprintApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "SprintApiError";
  }
}

async function failure(res: Response): Promise<SprintApiError> {
  const fallback = `Request failed with HTTP ${res.status}`;
  const body: unknown = await res.json().catch(() => null);
  const message =
    typeof body === "object" && body !== null
      ? ["error", "message"]
          .map((key) => (key in body ? Reflect.get(body, key) : undefined))
          .find((v): v is string => typeof v === "string" && v.length > 0)
      : undefined;
  return new SprintApiError(message ?? fallback, res.status);
}

/** Authenticated JSON against web's admin API; one retry on a refused token. */
async function request<T>(
  path: string,
  init: { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const send = (token: string) =>
    platformFetch(`${ADMIN_API_BASE_URL}/${path}`, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body === undefined
          ? {}
          : { "content-type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init.signal,
    });
  let token = await getAccessToken();
  let res = await send(token);
  if (res.status === 401) {
    token = await getAccessToken({ rejected: token });
    res = await send(token);
  }
  if (!res.ok) throw await failure(res);
  const body: T = await res.json();
  return body;
}

export const sprintApi = {
  list: () => request<{ sprints: SprintListItem[] }>("sprints"),
  detail: (id: string) => request<SprintDetail>(`sprints/${id}`),
  run: (runId: string) => request<{ run: CodingRun }>(`sprints/runs/${runId}`),
  cancel: (runId: string) =>
    request<{ run: CodingRun }>(`sprints/runs/${runId}/cancel`, {
      method: "POST",
    }),
  retry: (sprintId: string, slotId: string) =>
    request<{ slot: SprintSlot }>(`sprints/${sprintId}/slots/${slotId}/retry`, {
      method: "POST",
    }),
  terminalGet: (path: string, init: { signal: AbortSignal }) =>
    request<CodingRunTerminalPage>(path, init),
  terminalPost: (path: string, body: TerminalInputEvent) =>
    request<{ ok: true }>(path, { method: "POST", body }),
};

/** What only the full run carries; fetched once per finished run version. */
export type RunExtra = { terminal: boolean; summary: string | null };

const AGENT_STATUS: Record<CodingRunStatus, string> = {
  queued: "starting",
  running: "working",
  succeeded: "done",
  failed: "error",
  cancelled: "stopped",
};
const RUN_STATUS_LABEL: Record<CodingRunStatus, string> = {
  queued: "Queued",
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
};

const recent = (run: CodingRunSummary, now: number) =>
  isLiveCodingRunStatus(run.status) ||
  now - Date.parse(run.updatedAt) < WEEK_MS;

/** The newest run of each slot; a retry replaces the run it retried. */
function latestBySlot(runs: CodingRunSummary[]): Map<string, CodingRunSummary> {
  const latest = new Map<string, CodingRunSummary>();
  for (const run of runs) {
    const known = latest.get(run.slotId);
    if (!known || Date.parse(run.createdAt) > Date.parse(known.createdAt))
      latest.set(run.slotId, run);
  }
  return latest;
}

/**
 * Sprint runs as canvas agents: one card per slot (its latest run), keyed by
 * slot so a retry keeps the card's place. A run's parent is the card of its
 * slot's first dependency, when that card is shown.
 */
export function sprintAgents({
  details,
  extras,
  hidden,
  now,
}: {
  details: SprintDetail[];
  extras: ReadonlyMap<string, RunExtra>;
  hidden: ReadonlySet<string>;
  now: number;
}): Agent[] {
  const agents: Agent[] = [];
  for (const { sprint, slots, runs } of details) {
    const slotById = new Map(slots.map((s) => [s.id, s]));
    const shown = new Map<string, CodingRunSummary>();
    for (const [slotId, run] of latestBySlot(runs))
      if (slotById.has(slotId) && recent(run, now) && !hidden.has(run.id))
        shown.set(slotId, run);
    const parentOf = (slotId: string) => {
      const first = slotById.get(slotId)?.dependsOn[0];
      return first && first !== slotId && shown.has(first) ? first : null;
    };
    const rootOf = (slotId: string) => {
      const seen = new Set([slotId]);
      let current = slotId;
      for (let next = parentOf(current); next && !seen.has(next); ) {
        seen.add(next);
        current = next;
        next = parentOf(current);
      }
      return current;
    };
    for (const [slotId, run] of shown) {
      const slot = slotById.get(slotId);
      if (!slot) continue;
      const extra = extras.get(run.id);
      const config = { ...sprint.defaults, ...slot.config };
      const text =
        run.failure?.message || extra?.summary || RUN_STATUS_LABEL[run.status];
      const parent = parentOf(slotId);
      const ref: SprintRef = {
        runId: run.id,
        sprintId: sprint.id,
        slotId,
        sprintTitle: sprint.title,
        repo: run.repo,
        branch: run.branch,
        runStatus: run.status,
        terminal: run.status === "running" || extra?.terminal === true,
        text,
      };
      agents.push({
        id: `${SPRINT_PREFIX}${slotId}`,
        rootId: `${SPRINT_PREFIX}${rootOf(slotId)}`,
        parentId: parent ? `${SPRINT_PREFIX}${parent}` : null,
        sessionId: null,
        provider: "claude",
        name: slot.title,
        cwd: `${run.repo} · ${run.branch}`,
        status: AGENT_STATUS[run.status],
        activity: text,
        inputTokens: run.usage?.inputTokens ?? null,
        outputTokens: run.usage?.outputTokens ?? null,
        cachedTokens: run.usage?.cacheReadTokens ?? null,
        contextTokens: null,
        contextWindow: null,
        cost: run.usage?.costUsd ?? null,
        rateLimits: null,
        transcript: "",
        telemetryError: null,
        hasTerminal: true,
        settings: {
          model: config.model,
          reasoning: config.effort,
          permissions:
            config.permissionMode === "bypassPermissions"
              ? "bypass"
              : "default",
        },
        sprint: ref,
      });
    }
  }
  return agents;
}

export type SprintSync = {
  details: SprintDetail[];
  extras: ReadonlyMap<string, RunExtra>;
  /** When the shown data was fetched; null until the first sync lands. */
  syncedAt: number | null;
  error: string | null;
  /** Syncs now, e.g. after a cancel or retry. */
  refresh: () => void;
};

const settled = <T>(results: PromiseSettledResult<T>[]): T[] => {
  const signedOut = results.find(
    (r) => r.status === "rejected" && r.reason instanceof NotSignedInError,
  );
  if (signedOut?.status === "rejected") throw signedOut.reason;
  return results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
};

/**
 * Polls web while signed in: quickly while a run is live, slowly otherwise,
 * and at once when the window regains focus.
 */
export function useSprintSync(enabled: boolean): SprintSync {
  const [data, setData] = useState<Omit<SprintSync, "refresh">>({
    details: [],
    extras: new Map(),
    syncedAt: null,
    error: null,
  });
  const kick = useRef<() => void>(() => undefined);
  useEffect(() => {
    setData({ details: [], extras: new Map(), syncedAt: null, error: null });
    if (!enabled) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    let again = false;
    const extras = new Map<string, RunExtra & { updatedAt: string }>();
    const tick = async () => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      clearTimeout(timer);
      let delay = IDLE_SYNC_MS;
      try {
        const now = Date.now();
        const { sprints } = await sprintApi.list();
        const candidates = sprints.filter(
          (s) =>
            s.status === "active" ||
            (s.lastRunStatus !== undefined &&
              isLiveCodingRunStatus(s.lastRunStatus)) ||
            now - Date.parse(s.updatedAt) < WEEK_MS,
        );
        const details = settled(
          await Promise.allSettled(
            candidates.map((s) => sprintApi.detail(s.id)),
          ),
        );
        const latest = details.flatMap((d) =>
          [...latestBySlot(d.runs).values()].filter((r) => recent(r, now)),
        );
        settled(
          await Promise.allSettled(
            latest
              .filter(
                (r) =>
                  !isLiveCodingRunStatus(r.status) &&
                  extras.get(r.id)?.updatedAt !== r.updatedAt,
              )
              .map(async (r) => {
                const { run } = await sprintApi.run(r.id);
                extras.set(r.id, {
                  updatedAt: r.updatedAt,
                  terminal: run.terminal === true,
                  summary: run.result?.summary ?? null,
                });
              }),
          ),
        );
        const kept = new Set(latest.map((r) => r.id));
        for (const id of extras.keys()) if (!kept.has(id)) extras.delete(id);
        if (latest.some((r) => isLiveCodingRunStatus(r.status)))
          delay = LIVE_SYNC_MS;
        if (!cancelled)
          setData({
            details,
            extras: new Map(extras),
            syncedAt: now,
            error: null,
          });
      } catch (error) {
        if (error instanceof NotSignedInError) {
          busy = false;
          return;
        }
        if (!cancelled)
          setData((prev) => ({
            ...prev,
            error: error instanceof Error ? error.message : String(error),
          }));
      }
      busy = false;
      if (cancelled) return;
      if (again) {
        again = false;
        void tick();
      } else timer = setTimeout(tick, delay);
    };
    const syncNow = () => void tick();
    kick.current = syncNow;
    window.addEventListener("focus", syncNow);
    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener("focus", syncNow);
      kick.current = () => undefined;
    };
  }, [enabled]);
  return { ...data, refresh: () => kick.current() };
}
