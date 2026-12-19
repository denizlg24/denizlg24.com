"use client";

import { useSyncExternalStore } from "react";
import { DEFAULT_LOOK, isLook, LOOK_STORAGE_KEY, type Look } from "@/lib/look";

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-look"],
  });
  return () => observer.disconnect();
}

function readLook(): Look {
  const value = document.documentElement.dataset.look;
  return isLook(value) ? value : DEFAULT_LOOK;
}

function serverLook(): null {
  return null;
}

/** `null` until hydrated: the server cannot know which look the visitor picked. */
export function useLook(): Look | null {
  return useSyncExternalStore(subscribe, readLook, serverLook);
}

export function setLook(look: Look) {
  document.documentElement.dataset.look = look;
  if (window.self !== window.top) return;
  try {
    localStorage.setItem(LOOK_STORAGE_KEY, look);
  } catch {}
}
