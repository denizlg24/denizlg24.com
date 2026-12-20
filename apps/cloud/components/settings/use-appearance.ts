"use client";

import { useSyncExternalStore } from "react";
import {
  APPEARANCE_STORAGE_KEY,
  type Appearance,
  appearanceAttributes,
  DEFAULT_APPEARANCE,
  parseAppearance,
  serializeAppearance,
} from "@/lib/console/appearance";

const listeners = new Set<() => void>();
let cached: { raw: string | null; value: Appearance } | null = null;
/** Storage refused the last write: the cache is the truth until another tab writes. */
let sessionOnly = false;

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function readAppearance(): Appearance {
  if (sessionOnly && cached !== null) return cached.value;
  const raw = readRaw();
  if (cached === null || cached.raw !== raw) {
    cached = { raw, value: parseAppearance(raw) };
  }
  return cached.value;
}

function apply(appearance: Appearance): void {
  for (const [name, value] of Object.entries(
    appearanceAttributes(appearance),
  )) {
    document.documentElement.setAttribute(name, value);
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  apply(readAppearance());
  const onStorage = (event: StorageEvent) => {
    if (event.key !== APPEARANCE_STORAGE_KEY) return;
    sessionOnly = false;
    apply(readAppearance());
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function setAppearance(patch: Partial<Appearance>): void {
  const next = { ...readAppearance(), ...patch };
  const raw = serializeAppearance(next);
  try {
    window.localStorage.setItem(APPEARANCE_STORAGE_KEY, raw);
    sessionOnly = false;
  } catch {
    sessionOnly = true;
  }
  cached = { raw, value: next };
  apply(next);
  for (const listener of listeners) listener();
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(
    subscribe,
    readAppearance,
    () => DEFAULT_APPEARANCE,
  );
}

export function AppearanceSync(): null {
  useAppearance();
  return null;
}
