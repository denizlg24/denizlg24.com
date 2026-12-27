import { useSyncExternalStore } from "react";
import { z } from "zod";

/** Which model writes for this person on this device. */
const choiceSchema = z.object({
  where: z.enum(["hosted", "local"]),
  id: z.string().min(1),
  name: z.string().min(1),
});
export type Choice = z.infer<typeof choiceSchema>;

const KEY = "latex:model";
const listeners = new Set<() => void>();
let held: { raw: string | null; choice: Choice | null } = {
  raw: null,
  choice: null,
};

function read(): Choice | null {
  const raw = localStorage.getItem(KEY);
  if (raw !== held.raw) {
    let choice: Choice | null = null;
    try {
      choice = choiceSchema.parse(JSON.parse(raw ?? "null"));
    } catch {
      // Nothing chosen yet, or by an older version.
    }
    held = { raw, choice };
  }
  return held.choice;
}

export function choose(choice: Choice | null): void {
  if (choice) localStorage.setItem(KEY, JSON.stringify(choice));
  else localStorage.removeItem(KEY);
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

export const useChoice = (): Choice | null =>
  useSyncExternalStore(subscribe, read, () => null);
