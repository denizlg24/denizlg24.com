"use client";

import { useSyncExternalStore } from "react";
import {
  ACHIEVEMENTS,
  type AchievementId,
  applyEvent,
  EMPTY_PROGRESS,
  type GameEvent,
  levelFor,
  type Progress,
  parseProgress,
} from "./progress";

const STORAGE_KEY = "denizlg24:quest";

export interface Notice {
  id: number;
  kind: "achievement" | "xp" | "level";
  achievement?: AchievementId;
  xp: number;
  level?: number;
}

let current: Progress | null = null;
const listeners = new Set<() => void>();
const noticeListeners = new Set<(notice: Notice) => void>();
let noticeId = 0;

function load(): Progress {
  if (current) return current;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    current = raw ? parseProgress(JSON.parse(raw)) : EMPTY_PROGRESS;
  } catch {
    current = EMPTY_PROGRESS;
  }
  return current;
}

function persist(progress: Progress) {
  current = progress;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
  } catch {}
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY) return;
    current = null;
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useProgress(): Progress {
  return useSyncExternalStore(subscribe, load, () => EMPTY_PROGRESS);
}

export function getProgress(): Progress {
  return load();
}

export function onNotice(listener: (notice: Notice) => void) {
  noticeListeners.add(listener);
  return () => {
    noticeListeners.delete(listener);
  };
}

function notify(notice: Omit<Notice, "id">) {
  noticeId += 1;
  for (const listener of noticeListeners) listener({ ...notice, id: noticeId });
}

/** Returns the XP the event earned, 0 when it was already recorded. */
export function recordGameEvent(event: GameEvent): number {
  const before = load();
  const { progress, xpGained, unlocked } = applyEvent(before, event);
  if (progress === before) return 0;
  persist(progress);
  const bonus = unlocked.reduce((sum, id) => sum + ACHIEVEMENTS[id].xp, 0);
  if (xpGained > bonus) notify({ kind: "xp", xp: xpGained - bonus });
  for (const achievement of unlocked) {
    notify({
      kind: "achievement",
      achievement,
      xp: ACHIEVEMENTS[achievement].xp,
    });
  }
  const from = levelFor(before.xp).level;
  const to = levelFor(progress.xp).level;
  if (to > from) notify({ kind: "level", xp: progress.xp, level: to });
  return xpGained;
}

export function resetProgress() {
  persist(EMPTY_PROGRESS);
}
