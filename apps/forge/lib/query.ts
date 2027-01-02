"use client";

import {
  errorMessage,
  isApiError,
  isUnreachable,
} from "@repo/cloud-ui/api-error";
import { useCallback, useEffect, useSyncExternalStore } from "react";

export interface QueryState<T> {
  data: T | undefined;
  error: string | null;
  /** HTTP status of the last failure, so a page can tell 404 from 500. */
  status: number | null;
  /** The API answered nothing at all; stale data stays on screen. */
  unreachable: boolean;
  /** True only until the first answer for this key, never on refresh. */
  loading: boolean;
}

const IDLE: QueryState<never> = {
  data: undefined,
  error: null,
  status: null,
  unreachable: false,
  loading: true,
};

interface Entry<T> {
  state: QueryState<T>;
  listeners: Set<() => void>;
  inflight: Promise<void> | null;
  fetchedAt: number;
  /** Bumped by every write; a read that began under an older one is dropped. */
  version: number;
  refetchAfterInflight: boolean;
}

/** Answers younger than this are served from the cache on mount. */
const FRESH_MS = 5_000;

/**
 * One family of cached reads keyed by a string (an id, a group name or a
 * query string). The snapshot is the entry's state object, replaced on every
 * change, so `useSyncExternalStore` sees new data and the React Compiler never
 * memoizes a stale read.
 */
export class QueryFamily<T> {
  private readonly entries = new Map<string, Entry<T>>();

  constructor(private readonly fetcher: (key: string) => Promise<T>) {}

  private entry(key: string): Entry<T> {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        state: IDLE,
        listeners: new Set(),
        inflight: null,
        fetchedAt: 0,
        version: 0,
        refetchAfterInflight: false,
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  private set(key: string, patch: Partial<QueryState<T>>): void {
    const entry = this.entry(key);
    entry.state = { ...entry.state, ...patch };
    for (const listener of entry.listeners) listener();
  }

  snapshot = (key: string): QueryState<T> => this.entry(key).state;

  subscribe = (key: string, listener: () => void): (() => void) => {
    const entry = this.entry(key);
    entry.listeners.add(listener);
    return () => entry.listeners.delete(listener);
  };

  /** Fetches unless an answer is fresh or a request is already out. */
  load(key: string, force = false): Promise<void> {
    const entry = this.entry(key);
    if (entry.inflight) return entry.inflight;
    if (!force && Date.now() - entry.fetchedAt < FRESH_MS) {
      return Promise.resolve();
    }
    const startedAt = entry.version;
    entry.inflight = this.fetcher(key)
      .then((data) => {
        if (entry.version !== startedAt) return;
        entry.fetchedAt = Date.now();
        this.set(key, {
          data,
          error: null,
          status: null,
          unreachable: false,
          loading: false,
        });
      })
      .catch((error: unknown) => {
        if (entry.version !== startedAt) return;
        entry.fetchedAt = Date.now();
        const gone = isApiError(error) && error.status === 404;
        this.set(key, {
          // Stale data survives an outage, never a 404: a deleted resource
          // must leave the screen, not linger as if it still existed.
          ...(gone ? { data: undefined } : {}),
          error: errorMessage(error),
          status: isApiError(error) ? error.status : null,
          unreachable: isUnreachable(error),
          loading: false,
        });
      })
      .finally(() => {
        entry.inflight = null;
        if (entry.refetchAfterInflight) {
          entry.refetchAfterInflight = false;
          void this.load(key, true);
        }
      });
    return entry.inflight;
  }

  /** Replaces a key's data with a fresh answer a write already returned. */
  prime(key: string, data: T): void {
    const entry = this.entry(key);
    entry.version += 1;
    entry.fetchedAt = Date.now();
    this.set(key, {
      data,
      error: null,
      status: null,
      unreachable: false,
      loading: false,
    });
  }

  /** Refetches every loaded key, or one; mounted readers update in place. */
  invalidate(key?: string): void {
    const keys = key === undefined ? [...this.entries.keys()] : [key];
    for (const each of keys) {
      const entry = this.entries.get(each);
      if (!entry) continue;
      if (entry.inflight) {
        entry.version += 1;
        entry.refetchAfterInflight = true;
      } else {
        void this.load(each, true);
      }
    }
  }
}

export function createQuery<T>(fetcher: (key: string) => Promise<T>) {
  return new QueryFamily(fetcher);
}

const noopSubscribe = () => () => {};
const idleSnapshot = (): QueryState<never> => IDLE;

/**
 * Reads one key of a family; `null` skips the read. `intervalMs` refreshes in
 * the background while mounted, without flipping `loading`.
 */
export function useQuery<T>(
  family: QueryFamily<T>,
  key: string | null,
  options: { intervalMs?: number } = {},
): QueryState<T> & { reload: () => Promise<void> } {
  const { intervalMs } = options;
  const subscribe = useCallback(
    (listener: () => void) =>
      key === null ? noopSubscribe() : family.subscribe(key, listener),
    [family, key],
  );
  const getSnapshot = useCallback(
    (): QueryState<T> => (key === null ? IDLE : family.snapshot(key)),
    [family, key],
  );
  const state = useSyncExternalStore(subscribe, getSnapshot, idleSnapshot);

  useEffect(() => {
    if (key === null) return;
    void family.load(key);
    if (intervalMs === undefined) return;
    const timer = setInterval(() => void family.load(key, true), intervalMs);
    return () => clearInterval(timer);
  }, [family, key, intervalMs]);

  const reload = useCallback(
    () => (key === null ? Promise.resolve() : family.load(key, true)),
    [family, key],
  );

  return { ...state, reload };
}

/** `useQuery` with a refresh cadence that depends on the answer. */
export function useLiveQuery<T>(
  family: QueryFamily<T>,
  key: string | null,
  intervalMs: (data: T | undefined) => number,
): QueryState<T> & { reload: () => Promise<void> } {
  const query = useQuery(family, key);
  useQuery(family, key, { intervalMs: intervalMs(query.data) });
  return query;
}
