"use client";

import type {
  VivadoArtifact,
  VivadoJob,
  VivadoJobList,
  VivadoMessage,
  VivadoOverview,
  VivadoPart,
  VivadoProject,
  VivadoProjectFiles,
  VivadoRepositories,
  VivadoTerminal,
} from "@repo/schemas/cloud";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useVivado, type VivadoClient } from "./host";

export const ACTIVE_MS = 2_000;
export const IDLE_MS = 15_000;
/** An answer younger than this is served from the cache on mount. */
const FRESH_MS = 1_000;

export function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : "Request failed";
}

/** The admin client's errors carry the HTTP status as `code`, Forge's as `status`. */
export function errorStatus(error: unknown): number | null {
  if (!(error instanceof Error)) return null;
  if ("status" in error && typeof error.status === "number")
    return error.status;
  if ("code" in error && typeof error.code === "number") return error.code;
  return null;
}

export interface QueryState<T> {
  data: T | undefined;
  error: string | null;
  status: number | null;
  /** True until the first answer for this key. */
  loading: boolean;
}

interface Entry<T> {
  state: QueryState<T>;
  listeners: Set<() => void>;
  inflight: Promise<void> | null;
  fetchedAt: number;
  /** A read that began before a write answered is dropped. */
  version: number;
  again: boolean;
}

const IDLE: QueryState<never> = {
  data: undefined,
  error: null,
  status: null,
  loading: true,
};

export class QueryFamily<T> {
  private readonly entries = new Map<string, Entry<T>>();

  constructor(private readonly path: (key: string) => string) {}

  private entry(key: string): Entry<T> {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        state: IDLE,
        listeners: new Set(),
        inflight: null,
        fetchedAt: 0,
        version: 0,
        again: false,
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  private set(entry: Entry<T>, state: QueryState<T>): void {
    entry.state = state;
    for (const listener of entry.listeners) listener();
  }

  snapshot(key: string): QueryState<T> {
    return this.entry(key).state;
  }

  subscribe(key: string, listener: () => void): () => void {
    const { listeners } = this.entry(key);
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  load(client: VivadoClient, key: string, force = false): Promise<void> {
    const entry = this.entry(key);
    if (entry.inflight) return entry.inflight;
    if (!force && Date.now() - entry.fetchedAt < FRESH_MS) {
      return Promise.resolve();
    }
    const { version } = entry;
    entry.inflight = client
      .get<T>(this.path(key))
      .then(
        (data) => {
          if (entry.version !== version) return;
          entry.fetchedAt = Date.now();
          this.set(entry, { data, error: null, status: null, loading: false });
        },
        (error: unknown) => {
          if (entry.version !== version) return;
          entry.fetchedAt = Date.now();
          const status = errorStatus(error);
          this.set(entry, {
            // An outage keeps what is on screen; a deleted record leaves it.
            data: status === 404 ? undefined : entry.state.data,
            error: errorMessage(error),
            status,
            loading: false,
          });
        },
      )
      .finally(() => {
        entry.inflight = null;
        if (!entry.again) return;
        entry.again = false;
        void this.load(client, key, true);
      });
    return entry.inflight;
  }

  /** Puts a write's own answer in place of the cached one. */
  prime(key: string, data: T): void {
    const entry = this.entry(key);
    entry.version += 1;
    entry.fetchedAt = Date.now();
    this.set(entry, { data, error: null, status: null, loading: false });
  }

  /** Refetches what is on screen and forgets the freshness of the rest. */
  invalidate(client: VivadoClient, key?: string): void {
    for (const [each, entry] of this.entries) {
      if (key !== undefined && each !== key) continue;
      entry.version += 1;
      entry.fetchedAt = 0;
      if (entry.inflight) entry.again = true;
      else if (entry.listeners.size > 0) void this.load(client, each, true);
    }
  }
}

const id = encodeURIComponent;

/** Single answers are keyed `ALL`. */
export const ALL = "all";
export const overviewQuery = new QueryFamily<VivadoOverview>(() => "overview");
export const partsQuery = new QueryFamily<{
  parts: VivadoPart[];
  refreshing: boolean;
}>(() => "parts");
export const repositoriesQuery = new QueryFamily<VivadoRepositories>(
  () => "repositories",
);
export const projectsQuery = new QueryFamily<{ projects: VivadoProject[] }>(
  () => "projects",
);
export const projectQuery = new QueryFamily<VivadoProject>(
  (project) => `projects/${id(project)}`,
);
export const branchesQuery = new QueryFamily<{
  branches: string[];
  tags: string[];
}>((project) => `projects/${id(project)}/branches`);
export const filesQuery = new QueryFamily<VivadoProjectFiles>(
  (project) => `projects/${id(project)}/files`,
);
/** Keyed by `jobListPath`. */
export const jobsQuery = new QueryFamily<VivadoJobList>((path) => path);
export const jobQuery = new QueryFamily<VivadoJob>((job) => `jobs/${id(job)}`);
export const messagesQuery = new QueryFamily<{ messages: VivadoMessage[] }>(
  (job) => `jobs/${id(job)}/messages`,
);
export const artifactsQuery = new QueryFamily<{ artifacts: VivadoArtifact[] }>(
  (job) => `jobs/${id(job)}/artifacts`,
);
export const terminalsQuery = new QueryFamily<{ terminals: VivadoTerminal[] }>(
  () => "terminals",
);

/** Everything a queued, moved, cancelled or deleted job changes. */
export function invalidateJobs(client: VivadoClient): void {
  overviewQuery.invalidate(client);
  projectsQuery.invalidate(client);
  projectQuery.invalidate(client);
  jobsQuery.invalidate(client);
  jobQuery.invalidate(client);
}

const noop = () => undefined;

/**
 * Reads one key and keeps it current while the page is visible. `interval`
 * may depend on the answer; a changed `refreshKey` refetches at once.
 */
export function useVivadoQuery<T>(
  family: QueryFamily<T>,
  key: string | null,
  {
    interval,
    refreshKey,
  }: {
    interval?: number | ((data: T | undefined) => number);
    refreshKey?: string;
  } = {},
): QueryState<T> & { reload: () => Promise<void> } {
  const { client } = useVivado();
  const subscribe = useCallback(
    (listener: () => void) =>
      key === null ? noop : family.subscribe(key, listener),
    [family, key],
  );
  const getSnapshot = useCallback(
    (): QueryState<T> => (key === null ? IDLE : family.snapshot(key)),
    [family, key],
  );
  const state = useSyncExternalStore(
    subscribe,
    getSnapshot,
    (): QueryState<T> => IDLE,
  );
  const intervalMs =
    typeof interval === "function" ? interval(state.data) : interval;

  const refreshed = useRef(refreshKey);
  useEffect(() => {
    if (key === null) return;
    const force = refreshed.current !== refreshKey;
    refreshed.current = refreshKey;
    void family.load(client, key, force);
  }, [family, key, client, refreshKey]);

  useEffect(() => {
    if (key === null || intervalMs === undefined) return;
    const tick = () => {
      if (!document.hidden) void family.load(client, key, true);
    };
    const timer = setInterval(tick, intervalMs);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [family, key, client, intervalMs]);

  const reload = useCallback(
    () => (key === null ? Promise.resolve() : family.load(client, key, true)),
    [family, key, client],
  );
  return { ...state, reload };
}
