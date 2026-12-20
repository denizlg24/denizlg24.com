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
  /** API error code of the last failure. */
  code: string | null;
  /** The API answered nothing at all; stale data stays on screen. */
  unreachable: boolean;
  /** True only until the first answer for this key, never on refresh. */
  loading: boolean;
}

const IDLE: QueryState<never> = {
  data: undefined,
  error: null,
  status: null,
  code: null,
  unreachable: false,
  loading: true,
};

interface Entry<T> {
  state: QueryState<T>;
  listeners: Set<() => void>;
  inflight: Promise<void> | null;
  fetchedAt: number;
  /** Bumped by `prime`, so a read that started before a write cannot overwrite it. */
  generation: number;
  /** Replaced data a mounted reader may still render; released with the next replacement or the last reader. */
  retired: T[];
}

export interface QueryLifecycle<T> {
  /** Frees what a cached answer holds, once nothing renders it. */
  dispose: (data: T) => void;
  /** Keys sharing a group supersede one another: only the newest loaded is kept while others are unread. */
  group?: (key: string) => string;
  /** Drop an entry as soon as its last reader unmounts. */
  evictUnused?: boolean;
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

  constructor(
    private readonly fetcher: (key: string) => Promise<T>,
    private readonly lifecycle?: QueryLifecycle<T>,
  ) {}

  private entry(key: string): Entry<T> {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        state: IDLE,
        listeners: new Set(),
        inflight: null,
        fetchedAt: 0,
        generation: 0,
        retired: [],
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  private set(key: string, patch: Partial<QueryState<T>>): void {
    const entry = this.entry(key);
    const previous = entry.state.data;
    entry.state = { ...entry.state, ...patch };
    if (
      this.lifecycle &&
      previous !== undefined &&
      previous !== entry.state.data
    ) {
      this.releaseRetired(entry);
      entry.retired.push(previous);
      if (entry.listeners.size === 0) this.releaseRetired(entry);
    }
    for (const listener of entry.listeners) listener();
    if (entry.state.data !== undefined) this.sweep(key);
  }

  private releaseRetired(entry: Entry<T>): void {
    for (const data of entry.retired.splice(0)) this.lifecycle?.dispose(data);
  }

  private release(key: string, entry: Entry<T>): void {
    this.releaseRetired(entry);
    if (this.lifecycle?.evictUnused && !entry.inflight) this.evict(key, entry);
    else this.sweep(key);
  }

  private evict(key: string, entry: Entry<T>): void {
    this.releaseRetired(entry);
    if (entry.state.data !== undefined)
      this.lifecycle?.dispose(entry.state.data);
    this.entries.delete(key);
  }

  /** Evicts unread entries of the key's group that a newer loaded key has superseded. */
  private sweep(key: string): void {
    const group = this.lifecycle?.group;
    if (!group) return;
    const name = group(key);
    const members = [...this.entries].filter(
      ([other, entry]) =>
        group(other) === name && entry.state.data !== undefined,
    );
    const newest = members.reduce<string | null>((best, [other, entry]) => {
      const current = best === null ? null : this.entries.get(best);
      return !current || entry.fetchedAt >= current.fetchedAt ? other : best;
    }, null);
    for (const [other, entry] of members) {
      if (other !== newest && entry.listeners.size === 0 && !entry.inflight) {
        this.evict(other, entry);
      }
    }
  }

  snapshot = (key: string): QueryState<T> => this.entry(key).state;

  subscribe = (key: string, listener: () => void): (() => void) => {
    const entry = this.entry(key);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
      if (entry.listeners.size === 0 && this.entries.get(key) === entry) {
        this.release(key, entry);
      }
    };
  };

  /** Fetches unless an answer is fresh or a request is already out. */
  load(key: string, force = false): Promise<void> {
    const entry = this.entry(key);
    if (entry.inflight) return entry.inflight;
    if (!force && Date.now() - entry.fetchedAt < FRESH_MS) {
      return Promise.resolve();
    }
    const startedAt = entry.generation;
    entry.inflight = this.fetcher(key)
      .then((data) => {
        if (entry.generation !== startedAt) {
          this.lifecycle?.dispose(data);
          return;
        }
        entry.fetchedAt = Date.now();
        this.set(key, {
          data,
          error: null,
          status: null,
          code: null,
          unreachable: false,
          loading: false,
        });
      })
      .catch((error: unknown) => {
        if (entry.generation !== startedAt) return;
        entry.fetchedAt = Date.now();
        const gone = isApiError(error) && error.status === 404;
        this.set(key, {
          // Stale data survives an outage, never a 404: a deleted resource
          // must leave the screen, not linger as if it still existed.
          ...(gone ? { data: undefined } : {}),
          error: errorMessage(error),
          status: isApiError(error) ? error.status : null,
          code: isApiError(error) ? error.code : null,
          unreachable: isUnreachable(error),
          loading: false,
        });
      })
      .finally(() => {
        entry.inflight = null;
      });
    return entry.inflight;
  }

  /** Replaces a key's data with a fresh answer a write already returned. */
  prime(key: string, data: T): void {
    const entry = this.entry(key);
    entry.generation += 1;
    entry.fetchedAt = Date.now();
    this.set(key, {
      data,
      error: null,
      status: null,
      code: null,
      unreachable: false,
      loading: false,
    });
  }

  /** Refetches every loaded key, or one; mounted readers update in place. */
  invalidate(key?: string): void {
    const keys = key === undefined ? [...this.entries.keys()] : [key];
    for (const each of keys) {
      if (this.entries.has(each)) void this.load(each, true);
    }
  }
}

export function createQuery<T>(
  fetcher: (key: string) => Promise<T>,
  lifecycle?: QueryLifecycle<T>,
) {
  return new QueryFamily(fetcher, lifecycle);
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
