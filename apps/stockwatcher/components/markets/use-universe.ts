"use client";

import { useState } from "react";
import useSWR from "swr";
import { api } from "@/components/shared";
import { invertedFundRange } from "@/lib/fund-filter";
import type { Workspace } from "@/lib/models";
import {
  activeUniverseOf,
  invertedRange,
  type StockRow,
  savedUniverseSchema,
  type UniverseFilter,
} from "@/lib/universe";
import { packedResultSchema, unpackUniverse } from "@/lib/universe-wire";

export type UniverseData = {
  rows: StockRow[];
  minMarketCap: number;
  europe?: boolean;
  source: string;
  asOf: string | null;
  fetchedAt: number;
  stale: boolean;
};

async function load(url: string): Promise<UniverseData> {
  const { data, ...meta } = packedResultSchema.parse(await api<unknown>(url));
  return { ...unpackUniverse(data), ...meta };
}

const building = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "status" in error &&
  error.status === 503;

/** Every stock the relay covers, shared by all callers on the page. */
export function useUniverse(refresh = false, active = true) {
  const { data, error, isLoading, mutate } = useSWR<UniverseData, Error>(
    active ? "/api/universe" : null,
    load,
    {
      refreshInterval: refresh ? 5 * 60_000 : 0,
      revalidateOnFocus: false,
      dedupingInterval: 60_000,
      // Comparing 4k rows deeply on every poll costs more than drawing them.
      compare: (a, b) =>
        a?.fetchedAt === b?.fetchedAt &&
        a?.stale === b?.stale &&
        a?.rows.length === b?.rows.length &&
        a?.rows.at(-1)?.price === b?.rows.at(-1)?.price,
      onErrorRetry: (failure, _key, _config, revalidate, { retryCount }) => {
        if (!building(failure) && retryCount > 1) return;
        setTimeout(() => void revalidate({ retryCount }), 20_000);
      },
    },
  );
  return {
    data,
    error: data ? undefined : error,
    building: !data && building(error),
    isLoading,
    retry: () => void mutate(),
  };
}

/** `useState` whose value outlives the component, so a view reopens as it was left. */
export function remembered<T>(initial: T) {
  let current = initial;
  return function useRemembered() {
    const [value, setValue] = useState(current);
    const update = (next: T) => {
      current = next;
      setValue(next);
    };
    return [value, update] as const;
  };
}

export type SaveWorkspace = (
  update: (data: Workspace) => Workspace,
) => Promise<void>;
type Draft = { base: string; filter: UniverseFilter };
const useDraft = remembered<Draft | null>(null);

/**
 * The universe in use with the user's unsaved edits on top. Edits apply at
 * once; they reach the workspace only through `saveChanges` or `saveAs`, and
 * are dropped when the saved filter underneath them changes.
 */
export function useUniverseEditor(
  workspace: Workspace,
  save: SaveWorkspace,
  notify: (text: string, error?: boolean) => void,
) {
  const active = activeUniverseOf(workspace);
  const base = `${active.id}:${JSON.stringify(active.filter)}`;
  const [draft, setDraft] = useDraft();
  const filter = draft?.base === base ? draft.filter : active.filter;
  const dirty = JSON.stringify(filter) !== JSON.stringify(active.filter);
  const store = async (
    message: string,
    change: (data: Workspace) => Workspace,
  ) => {
    try {
      await save(change);
      notify(message);
      return true;
    } catch (error) {
      notify(
        error instanceof Error ? error.message : "The universe was not saved.",
        true,
      );
      return false;
    }
  };
  /** What stops this name and filter from being saved, or null. */
  const problem = (name: string, id: string | null) => {
    const range = invertedRange(filter) ?? invertedFundRange(filter.etf);
    if (range) return `${range.label}: the minimum is above the maximum.`;
    const parsed = savedUniverseSchema.safeParse({
      id: id ?? crypto.randomUUID(),
      name,
      filter,
    });
    if (!parsed.success)
      return name.trim()
        ? (parsed.error.issues[0]?.message ?? "This universe is not valid.")
        : "Enter a name.";
    const key = name.trim().toLowerCase();
    if (
      workspace.universes.some(
        (item) => item.id !== id && item.name.toLowerCase() === key,
      )
    )
      return `“${name.trim()}” already exists.`;
    if (!id && workspace.universes.length >= 20)
      return "You can save up to 20 universes. Delete one first.";
    return null;
  };
  return {
    active,
    filter,
    dirty,
    saved: workspace.universes,
    problem,
    setFilter: (next: UniverseFilter) => setDraft({ base, filter: next }),
    revert: () => setDraft(null),
    saveChanges: () =>
      store(`${active.name} saved.`, (data) => ({
        ...data,
        universes: data.universes.map((item) =>
          item.id === active.id ? { ...item, filter } : item,
        ),
      })),
    saveAs: (name: string) => {
      const universe = savedUniverseSchema.parse({
        id: crypto.randomUUID(),
        name,
        filter,
      });
      return store(`${universe.name} saved and in use.`, (data) => ({
        ...data,
        universes: [...data.universes, universe],
        activeUniverse: universe.id,
      }));
    },
    rename: (id: string, name: string) =>
      store(`Renamed to ${name.trim()}.`, (data) => ({
        ...data,
        universes: data.universes.map((item) =>
          item.id === id ? { ...item, name: name.trim() } : item,
        ),
      })),
    remove: (id: string, name: string) =>
      store(`${name} deleted.`, (data) => ({
        ...data,
        universes: data.universes.filter((item) => item.id !== id),
        activeUniverse: data.activeUniverse === id ? null : data.activeUniverse,
      })),
    activate: (id: string | null) => {
      setDraft(null);
      const { name } = activeUniverseOf({ ...workspace, activeUniverse: id });
      return store(`Using ${name}.`, (data) => ({
        ...data,
        activeUniverse: id,
      }));
    },
  };
}
export type UniverseEditor = ReturnType<typeof useUniverseEditor>;
