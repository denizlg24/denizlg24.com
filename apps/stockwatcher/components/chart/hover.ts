"use client";

import { useSyncExternalStore } from "react";

/** Index of the bar under the pointer, kept outside React state so moving the crosshair re-renders only what shows it. */
export type HoverStore = {
  get: () => number | null;
  set: (index: number | null) => void;
  subscribe: (listener: () => void) => () => void;
};

export function createHoverStore(): HoverStore {
  let current: number | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (index) => {
      if (index === current) return;
      current = index;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const none = () => null;
export const useHover = (store: HoverStore) =>
  useSyncExternalStore(store.subscribe, store.get, none);
