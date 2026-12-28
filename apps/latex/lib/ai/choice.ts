import { useSyncExternalStore } from "react";
import { z } from "zod";

/**
 * Which model does each job for this person on this device. `credits` is ours,
 * paid from their balance; its id is always `credits`, and the server knows
 * which model that is.
 */
const choiceSchema = z.object({
  where: z.enum(["credits", "hosted", "local"]),
  id: z.string().min(1),
  name: z.string().min(1),
});
export type Choice = z.infer<typeof choiceSchema>;

const KEYS = {
  assistant: "latex:model",
  completions: "latex:completions",
} as const;
export type Job = keyof typeof KEYS;

const listeners = new Set<() => void>();
const held: Record<Job, { raw: string | null; choice: Choice | null }> = {
  assistant: { raw: null, choice: null },
  completions: { raw: null, choice: null },
};

function read(job: Job): Choice | null {
  const raw = localStorage.getItem(KEYS[job]);
  if (raw !== held[job].raw) {
    let choice: Choice | null = null;
    try {
      choice = choiceSchema.parse(JSON.parse(raw ?? "null"));
    } catch {
      // Nothing chosen yet, or by an older version.
    }
    held[job] = { raw, choice };
  }
  return held[job].choice;
}

/** Turned off without forgetting the model, so it can be turned on again. */
const PAUSED = "latex:completions-off";

export function pauseCompletions(paused: boolean): void {
  if (paused) localStorage.setItem(PAUSED, "1");
  else localStorage.removeItem(PAUSED);
  for (const listener of listeners) listener();
}

export function choose(job: Job, choice: Choice | null): void {
  if (job === "completions") localStorage.removeItem(PAUSED);
  if (choice) localStorage.setItem(KEYS[job], JSON.stringify(choice));
  else localStorage.removeItem(KEYS[job]);
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
};

const readers = {
  assistant: () => read("assistant"),
  completions: () => read("completions"),
};

export const useChoice = (job: Job): Choice | null =>
  useSyncExternalStore(subscribe, readers[job], () => null);

export const useCompletionsPaused = (): boolean =>
  useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(PAUSED) !== null,
    () => false,
  );
