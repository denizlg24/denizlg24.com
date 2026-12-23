import type { RunStatus } from "./labels";

export type PromptRemoval = "refuse" | "archive" | "delete";

/**
 * What deleting a prompt comes to, by the evals made with it: a waiting or
 * running one still needs its text, and an ended one is a record of it.
 */
export function promptRemoval(statuses: readonly RunStatus[]): PromptRemoval {
  if (statuses.some((status) => status === "queued" || status === "running"))
    return "refuse";
  return statuses.length > 0 ? "archive" : "delete";
}
